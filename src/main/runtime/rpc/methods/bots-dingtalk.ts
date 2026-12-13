// Host RPC methods for local DingTalk setup, pairing completion, people lookup, disconnect and diagnostics.
import { botDingTalkApps, dingtalkMembersOf } from '../../../../shared/bot-types'
import {
  BOT_DINGTALK_OFF,
  DINGTALK_CLIENT_ID_PATTERN,
  type ConnectorDingTalkConnectResult,
  type ConnectorDingTalkDiagnosticsResult,
  type ConnectorDingTalkPairingResult,
  type ConnectorDingTalkPeopleResult,
  type ConnectorDingTalkQrPollResult,
  type ConnectorDingTalkQrStartResult,
  type ConnectorDingTalkResult,
  type ConnectorDingTalkState
} from '../../../../shared/connector-bot-dingtalk-contract'
import {
  BotDingTalkClientId,
  BotDingTalkConnectManual,
  BotDingTalkDisconnect,
  BotDingTalkPeople,
  BotDingTalkQrSession,
  BotDingTalkStartQr
} from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { createLocalConnectorRpc } from '../../../connector-cloud/local-connector-host-rpc'
import {
  DingTalkCredentialStore,
  type DingTalkAppCredentialInput
} from '../../../dingtalk/dingtalk-credential-store'
import { buildDingTalkDiagnosticsBundle } from '../../../dingtalk/dingtalk-diagnostics'
import type { DingTalkHostService } from '../../../dingtalk/dingtalk-host-service'
import {
  cancelDingTalkQrSession,
  pollDingTalkQrSession,
  saveAndConnectDingTalkApp,
  startDingTalkQrSession,
  toDingTalkAppStatus
} from '../../../dingtalk/dingtalk-setup-service'
import { dingtalkConnectorOn } from '../../../dingtalk/dingtalk-switch'
import type { RpcContext } from '../core'
import { defineMethod } from '../core'

const ok = <T>(value: T): ConnectorDingTalkResult<T> => ({ ok: true, value })
const fail = <T>(error: string): ConnectorDingTalkResult<T> => ({ ok: false, error })

const dingtalkRpc = createLocalConnectorRpc<
  RpcContext,
  DingTalkHostService,
  DingTalkAppCredentialInput
>({
  offError: BOT_DINGTALK_OFF,
  isEnabled: dingtalkConnectorOn,
  getHost: (ctx) => ctx.runtime.dingtalkHost,
  getLifecycle: (ctx) => ctx.runtime.dingtalkHostLifecycle,
  overwriteCredentials: (filePath, cred) =>
    new DingTalkCredentialStore(filePath).overwriteWithApp(cred)
})

export const BOT_DINGTALK_METHODS = [
  defineMethod({
    name: 'bots.dingtalk.state',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: (_params, ctx): Promise<ConnectorDingTalkResult<ConnectorDingTalkState>> =>
      dingtalkRpc.readState(
        ctx,
        async (host) => ({ apps: (await host.listAppStates()).map(toDingTalkAppStatus) }),
        { apps: [] }
      )
  }),
  defineMethod({
    name: 'bots.dingtalk.startQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkStartQr,
    handler: ({ botId }, ctx): Promise<ConnectorDingTalkResult<ConnectorDingTalkQrStartResult>> =>
      dingtalkRpc.withSetupHost(ctx, async () =>
        ctx.runtime.bots.list().some((entry) => entry.id === botId)
          ? startDingTalkQrSession(botId)
          : fail('bot_not_found')
      )
  }),
  defineMethod({
    name: 'bots.dingtalk.pollQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkQrSession,
    handler: (
      { sessionId },
      ctx
    ): Promise<ConnectorDingTalkResult<ConnectorDingTalkQrPollResult>> =>
      dingtalkRpc.withSetupHost(ctx, (host, recovery) =>
        pollDingTalkQrSession(host, (id, u) => ctx.runtime.bots.update(id, u), sessionId, recovery)
      )
  }),
  defineMethod({
    name: 'bots.dingtalk.cancelQr',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkQrSession,
    handler: ({ sessionId }, ctx): Promise<ConnectorDingTalkResult<undefined>> =>
      dingtalkRpc.withSetupHost(ctx, async () => {
        cancelDingTalkQrSession(sessionId)
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.dingtalk.connectManual',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkConnectManual,
    handler: (params, ctx): Promise<ConnectorDingTalkResult<ConnectorDingTalkConnectResult>> =>
      dingtalkRpc.withSetupHost(ctx, async (host, recovery) => {
        // Checked before the secret is saved: linking a Client ID another bot holds would re-point it,
        // and a second Stream client on one robot splits its messages.
        const bots = ctx.runtime.bots.list()
        const target = bots.find((bot) => bot.id === params.botId)
        if (!target) {
          return fail('bot_not_found')
        }
        const existing = botDingTalkApps(target).find((app) => app.clientId === params.clientId)
        if (params.replaceClientId) {
          if (params.replaceClientId !== params.clientId) {
            return fail('client_id_mismatch')
          }
          if (!existing) {
            return fail('app_not_found')
          }
        }
        if (
          bots.some(
            (bot) =>
              bot.id !== params.botId &&
              botDingTalkApps(bot).some((app) => app.clientId === params.clientId)
          )
        ) {
          return fail('app_already_linked')
        }
        if (!DINGTALK_CLIENT_ID_PATTERN.test(params.clientId)) {
          return ok({ status: 'auth_error', error: 'invalid_credentials' })
        }
        try {
          return ok(
            await saveAndConnectDingTalkApp(
              host,
              (id, u) => ctx.runtime.bots.update(id, u),
              {
                botId: params.botId,
                clientId: params.clientId,
                clientSecret: params.clientSecret,
                origin: 'manual',
                ...(params.replaceClientId ? { replaceClientId: params.replaceClientId } : {}),
                // Recovery rewrites an unreadable store: the bot record still knows the owner.
                ...(!host && existing ? { known: existing } : {})
              },
              recovery
            )
          )
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'connect_failed')
        }
      })
  }),
  defineMethod({
    name: 'bots.dingtalk.completePairing',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkClientId,
    handler: (
      { clientId },
      ctx
    ): Promise<ConnectorDingTalkResult<ConnectorDingTalkPairingResult>> =>
      dingtalkRpc.withHost<ConnectorDingTalkPairingResult>(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(clientId)
        if (!cred?.ownerStaffId) {
          return ok({ paired: false })
        }
        const live = (await host.listAppStates(cred.botId)).find((s) => s.clientId === clientId)
        return ok({
          paired: true,
          ownerStaffId: cred.ownerStaffId,
          ...(live ? { app: toDingTalkAppStatus(live) } : {})
        })
      })
  }),
  defineMethod({
    name: 'bots.dingtalk.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkPeople,
    handler: (
      { clientId, query },
      ctx
    ): Promise<ConnectorDingTalkResult<ConnectorDingTalkPeopleResult>> =>
      dingtalkRpc.withHost(ctx, async (host) => {
        const needle = query.trim().toLowerCase()
        const people = host.stateStore
          .listSeenPeople(clientId)
          .map((p) => ({ staffId: p.staffId, name: p.nick || p.staffId }))
          .filter(
            (p) =>
              !needle ||
              p.name.toLowerCase().includes(needle) ||
              p.staffId.toLowerCase().includes(needle)
          )
        return ok({ people })
      })
  }),
  defineMethod({
    name: 'bots.dingtalk.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkDisconnect,
    handler: ({ botId, clientId }, ctx): Promise<ConnectorDingTalkResult<undefined>> =>
      dingtalkRpc.withHost(ctx, async (host) => {
        const cred = await host.credentialStore.getApp(clientId)
        if (cred && cred.botId !== botId) {
          return fail('app_not_found')
        }
        host.router.clearPairingCode(clientId)
        await host.disconnectApp(clientId, { deleteCredentials: true })
        await ctx.runtime.bots
          .update(botId, (saved) => ({
            dingtalkApps: (saved.dingtalkApps ?? []).filter((entry) => entry.clientId !== clientId),
            members: saved.members.filter(
              (m) => !(m.source === 'dingtalk' && m.workspaceId === clientId)
            )
          }))
          .catch((error: unknown) => {
            if (!(error instanceof Error && error.message === 'bot_not_found')) {
              throw error
            }
          })
        return ok(undefined)
      })
  }),
  defineMethod({
    name: 'bots.dingtalk.exportDiagnostics',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotDingTalkClientId,
    handler: (
      { clientId },
      ctx
    ): Promise<ConnectorDingTalkResult<ConnectorDingTalkDiagnosticsResult>> =>
      dingtalkRpc.withHost(ctx, async (host) => {
        const app = (await host.listAppStates()).find((entry) => entry.clientId === clientId)
        if (!app) {
          return fail('app_not_found')
        }
        const bot = ctx.runtime.bots.list().find((entry) => entry.id === app.botId)
        return ok({
          json: JSON.stringify(
            buildDingTalkDiagnosticsBundle({
              clientId: app.clientId,
              streamState: app.streamState,
              streamHistory: app.streamHistory,
              apiErrors: app.apiErrors,
              ownerBound: Boolean(app.ownerStaffId),
              memberCount: bot ? dingtalkMembersOf(bot.members, clientId).length : 0,
              cardsAvailable: host.bridge.cards.cardsAvailable(clientId)
            }),
            null,
            2
          )
        })
      })
  })
]
