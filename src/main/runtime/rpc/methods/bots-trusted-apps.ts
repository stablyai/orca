// Trusted local app registration and unattended per-project bot ensure RPC methods.
// Preserves Orca's security baseline: ordinary callers and in-chat agents still go through
// `bots.createOffer`; only explicitly enrolled trusted apps with valid capability tokens
// may call `bots.trustedApps.ensureBot` within their approved namespace and preset scope.
import {
  normalizeTrustedAppNamespaces,
  normalizeTrustedAppPresetIds,
  type BotBindingInspectResult,
  type BotTrustedEnsureResult
} from '#shared/bots/bot-trusted-app'
import {
  BotTrustedAppEnsureBotParams,
  BotTrustedAppInspectBindingParams,
  BotTrustedAppListBindingsParams,
  BotTrustedAppRegisterParams,
  BotTrustedAppRevokeParams,
  BotTrustedAppRotateTokenParams
} from '#shared/rpc-contract/bots-trusted-app-params'
import { buildBotSessionMapping, toBotTrustedSummary } from '../../../bots/bot-binding-mapping'
import { loadAndValidateBotPresetBundle } from '../../../bots/bot-preset-bundle'
import { findBotByExternalBinding } from '../../../bots/bot-trusted-app-ensure'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../core'

class TrustedAppAgentCallerError extends Error {
  readonly code = 'trusted_app_agent_caller_forbidden' as const
  constructor(message: string) {
    super(message)
    this.name = 'TrustedAppAgentCallerError'
  }
}

/** Enforces transport-verified local desktop owner provenance; CLI sockets, agents, and plugins cannot manage grants. */
function assertDesktopOwnerCaller(context: RpcContext, action: string): void {
  if (context.caller?.kind !== 'desktop' || context.plugin !== undefined) {
    throw new TrustedAppAgentCallerError(
      `Only the local Orca desktop owner can ${action} trusted apps. Agents, CLI callers, and plugins cannot manage trusted-app grants.`
    )
  }
}

export const BOT_TRUSTED_APP_METHODS = [
  defineMethod({
    name: 'bots.trustedApps.register',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRegisterParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'register')
      const allowedNamespaces = normalizeTrustedAppNamespaces(
        params.appId,
        params.allowedNamespaces
      )
      const allowedPresetIds = normalizeTrustedAppPresetIds(params.allowedPresetIds)
      const result = await context.runtime.parts.bots.trustedApps.register({
        appId: params.appId,
        displayName: params.displayName,
        allowedNamespaces,
        allowedPresetIds,
        defaultAgent: params.defaultAgent,
        rotateToken: params.rotateToken
      })
      console.info(
        `[bots] trusted app ${result.status}: appId=${result.app.appId} namespaces=${result.app.allowedNamespaces.join(',')}`
      )
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.list',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => ({
      apps: await runtime.parts.bots.trustedApps.list()
    })
  }),
  defineMethod({
    name: 'bots.trustedApps.revoke',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRevokeParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'revoke')
      const result = await context.runtime.parts.bots.trustedApps.revoke(params.appId)
      if (result.revoked) {
        console.info(`[bots] trusted app revoked: appId=${params.appId}`)
      }
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.rotateToken',
    ...notShared('host-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppRotateTokenParams,
    handler: async (params, context) => {
      assertDesktopOwnerCaller(context, 'rotate tokens for')
      const result = await context.runtime.parts.bots.trustedApps.rotateToken(params.appId)
      console.info(`[bots] trusted app token rotated: appId=${params.appId}`)
      return result
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.ensureBot',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppEnsureBotParams,
    handler: async (params, { runtime }): Promise<BotTrustedEnsureResult> => {
      runtime.parts.bots.records.assertEnabled()
      // Authenticate app token and namespace scope before reading any caller-supplied preset path.
      await runtime.parts.bots.trustedApps.authenticate({
        appId: params.appId,
        appToken: params.appToken,
        externalKey: params.externalKey
      })
      // Validate preset bundle before creating or touching any bot so damaged presets fail cleanly.
      const preset = params.presetPath
        ? await loadAndValidateBotPresetBundle(params.presetPath, {
            expectedDigest: params.expectedPresetDigest
          })
        : null
      const trustedApp = await runtime.parts.bots.trustedApps.verify({
        appId: params.appId,
        appToken: params.appToken,
        externalKey: params.externalKey,
        presetId: preset?.manifest.presetId
      })
      const ensured = await runtime.parts.bots.records.trustedApp.ensure({
        appId: trustedApp.appId,
        externalKey: params.externalKey,
        projectId: params.projectId,
        projectName: params.projectName,
        name: params.name,
        agent: params.agent ?? trustedApp.defaultAgent,
        preset
      })
      const { bot, sessionMapping } = await buildBotSessionMapping(runtime, ensured.bot, {
        ensureHomeChat: params.ensureHomeChat !== false
      })
      if (ensured.created) {
        console.info(
          `[bots] trusted app created bound bot: appId=${trustedApp.appId} externalKey=${params.externalKey} botId=${bot.id}`
        )
      }
      return {
        created: ensured.created,
        bound: true,
        binding: bot.externalBinding!,
        bot: toBotTrustedSummary(bot),
        sessionMapping,
        loaded: ensured.loaded
      }
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.inspectBinding',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppInspectBindingParams,
    handler: async (params, { runtime }): Promise<BotBindingInspectResult> => {
      const bots = runtime.parts.bots.records.list()
      let target
      if (params.bot) {
        const key = params.bot.toLowerCase()
        target =
          bots.find((entry) => entry.id === params.bot) ??
          bots.find((entry) => entry.name.toLowerCase() === key)
      } else if (params.appId && params.externalKey) {
        target = findBotByExternalBinding(bots, params.appId, params.externalKey)
      } else {
        throw new InvalidArgumentError('Pass either --bot or both --app and --external-key.')
      }
      if (!target) {
        return {
          bound: false,
          binding: null,
          bot: null,
          sessionMapping: null,
          loaded: null
        }
      }
      const { bot, sessionMapping } = await buildBotSessionMapping(runtime, target, {
        ensureHomeChat: params.ensureHomeChat === true
      })
      const loaded = await runtime.parts.bots.records.trustedApp.readPresetReceipt(bot)
      return {
        bound: true,
        binding: bot.externalBinding ?? null,
        bot: toBotTrustedSummary(bot),
        sessionMapping,
        loaded
      }
    }
  }),
  defineMethod({
    name: 'bots.trustedApps.listBindings',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotTrustedAppListBindingsParams,
    handler: async (params, { runtime }) => {
      const bots = runtime.parts.bots.records
        .list()
        .filter(
          (entry) =>
            entry.externalBinding !== undefined &&
            (!params.appId || entry.externalBinding.appId === params.appId)
        )
      return {
        bindings: bots.map((bot) => ({
          binding: bot.externalBinding!,
          bot: toBotTrustedSummary(bot)
        }))
      }
    }
  })
] as const
