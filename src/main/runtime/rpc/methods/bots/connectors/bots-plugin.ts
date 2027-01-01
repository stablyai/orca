import { randomBytes } from 'node:crypto'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS } from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import { errorMessage } from '#shared/errors/error-message'
import { pluginError, type PluginHostCallOutcome } from '#shared/plugins/frames/plugin-protocol'
import { botPluginAccounts } from '#shared/bot-types'
import { SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import {
  BOT_PLUGIN_OFF,
  type ConnectorPluginClaim,
  type ConnectorPluginRefusal,
  type ConnectorPluginSignIn,
  type ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import type { ConnectorTelegramPeopleResult } from '#shared/connector-bot-telegram-contract'
import {
  isLocalConnectorHostFailureReason,
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
} from '#shared/connectors/local-connector-host-contract'
import {
  BotPluginAccountRef,
  BotPluginConnect,
  BotPluginPanelRequest,
  BotPluginPeople,
  BotPluginSignIn,
  BotPluginSignInRef
} from '#shared/rpc-contract/bots-connector-setup-params'
import {
  botShareScopeOf,
  endSignInWithAccess
} from '../../../../../bots/team-share/bot-share-chats'
import {
  botShareLocalConnectorAnswer,
  viewedAnswer
} from '../../../../../bots/team-share/bot-share-connector-views'
import { botShareScopedView } from '../../../../../bots/team-share/bot-share-scoped-view'
import { createLocalConnectorRpc } from '../../../../../connector-cloud/local-connector-host-rpc'
import type { ChatSignedIn } from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import type { ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ChatAppConnectInput } from '../../../../../plugins/chat-apps/chat-app-host-install'
import type { ChatAppConnectionKeeper } from '../../../../../plugins/chat-apps/chat-app-connection-keeper'
import { MEMBER_FILTERED } from '../../../callers/rpc-method-callers'
import { defineMethod, type RpcContext } from '../../../core'

const TEAMMATE = {
  phone: 'refused',
  teammate: { class: 'scoped', hostWindow: 'none', member: false }
} as const

const pluginRpc = createLocalConnectorRpc<RpcContext, ChatAppConnectionKeeper, null>({
  offError: BOT_PLUGIN_OFF,
  getHost: () => null,
  getLifecycle: (ctx) => ctx.runtime.parts.bots.chatAppHostLifecycle,
  isTeammate: (ctx) => botShareScopeOf(ctx) !== null,
  teammateAnswer: botShareLocalConnectorAnswer,
  overwriteCredentials: async (path) => {
    const { dropUnreadableChatAppAccounts } =
      await import('../../../../../plugins/chat-apps/chat-app-account-store')
    await dropUnreadableChatAppAccounts(path)
  }
})

type SetupHost = Parameters<Parameters<typeof pluginRpc.withSetupHost>[1]>

async function connectAccount(
  ctx: RpcContext,
  running: SetupHost[0],
  recovery: SetupHost[1],
  { accountId, replaceUnreadable, ...input }: ChatAppConnectInput,
  { owner: by, signal }: { owner?: ChatSignedIn['owner']; signal?: AbortSignal } = {}
): Promise<ConnectorPluginClaim | ConnectorPluginRefusal> {
  if (running) {
    return running.connectListed(input, accountId, { by, signal })
  }
  // Also when they became unreadable while somebody signed in: only the owner gives them up.
  if (!replaceUnreadable) {
    return { status: 'refused', reason: 'not-saved' }
  }
  // Another copy of Orca may still read the old logins, so a wrong one must not cost them.
  const refused = await ctx.runtime.parts.bots.chatAppHostLifecycle!.checkLogin(input, accountId)
  if (refused) {
    return refused
  }
  if (signal?.aborted) {
    return { status: 'refused', reason: 'gone' }
  }
  const host = await recovery!.overwriteAndStart(null)
  return host.connectListed(input, accountId, { by, signal })
}

/** Whose window it is: a teammate's own is nobody else's. */
const byOf = (ctx: RpcContext): string => botShareScopeOf(ctx)?.accountId ?? ''

/** Signing in by itself connects the account, so no login waits for a window. Null when the plugin
 *  takes the fields as the login. */
function beginSignIn(
  ctx: RpcContext,
  input: ChatAppConnectInput,
  before?: ChatLogin
): ConnectorPluginSignIn | null {
  const { botId } = input
  const name = ctx.runtime.parts.bots.records.list().find(({ id }) => id === botId)?.name ?? ''
  return ctx.runtime.parts.bots.chatAppHostLifecycle!.signIns.begin(
    input,
    { by: byOf(ctx), name, before },
    async ({ login, owner }, signal) => {
      const answer = await pluginRpc.withSetupHost(ctx, async (running, recovery) => ({
        ok: true,
        value: await connectAccount(ctx, running, recovery, { ...input, login }, { owner, signal })
      }))
      return answer.ok ? answer.value : { status: 'refused', reason: 'not-saved' }
    },
    (signal) =>
      void pluginRpc
        .withHost(ctx, async (host) => ({
          ok: true,
          value: await host.takeBack(signal)
        }))
        .catch((error: unknown) =>
          console.warn('[chat-apps] could not take back an account that nobody waits for', error)
        )
  )
}

export const BOT_PLUGIN_METHODS = [
  defineMethod({
    name: 'bots.plugin.panelRequest',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotPluginPanelRequest,
    handler: async (
      {
        callerId,
        contributionId,
        input,
        timeoutMs = PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
        ...params
      },
      ctx
    ): Promise<PluginHostCallOutcome> => {
      const deadline = new AbortController()
      const timedOut = new Error('Plugin request timed out.')
      const timer = setTimeout(() => deadline.abort(timedOut), timeoutMs)
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline.signal]) : deadline.signal
      try {
        const { requestChatAppPanel } =
          await import('../../../../../plugins/chat-apps/chat-app-plugin-slot')
        signal.throwIfAborted()
        const output = await waitForPromiseWithSignal(
          requestChatAppPanel({
            ...params,
            input: input ?? null,
            caller: {
              id: callerId ?? randomBytes(9).toString('base64url'),
              surface: 'panel',
              contributionId
            },
            timeoutMs,
            signal
          }),
          signal
        )
        signal.throwIfAborted()
        return { ok: true, value: { output } }
      } catch (error) {
        const refusal = signal.aborted
          ? signal.reason === timedOut
            ? 'timeout'
            : 'cancelled'
          : error instanceof Error && 'code' in error
            ? error.code
            : null
        const { code, message } = pluginError(
          refusal,
          errorMessage(signal.aborted ? signal.reason : error)
        )
        return { ok: false, code, error: message }
      } finally {
        clearTimeout(timer)
      }
    }
  }),
  defineMethod({
    name: 'bots.plugin.state',
    permission: 'accounts-admin',
    share: SHARE_SCOPED,
    callers: {
      phone: 'refused',
      teammate: MEMBER_FILTERED
    },
    params: null,
    handler: async (_params, ctx) => {
      const read = await pluginRpc.readState(ctx, (host) => host.accounts(), [])
      const failure = read.ok ? undefined : read.error
      if (failure !== undefined && !isLocalConnectorHostFailureReason(failure)) {
        return { ok: false as const, error: failure }
      }
      // Lazy, so that no plugin code loads with the connectors.
      const { listChatApps } = await import('../../../../../plugins/chat-apps/chat-app-plugin-slot')
      const apps = listChatApps()
      const value: ConnectorPluginState = read.ok
        ? { apps, accounts: read.value }
        : { apps, accounts: [], failure }
      return viewedAnswer({ ok: true, value }, botShareScopedView(ctx)?.['bots.plugin.state'])
    }
  }),
  defineMethod({
    name: 'bots.plugin.connect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginConnect,
    handler: (input, ctx) =>
      pluginRpc.withSetupHost<
        ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn
      >(ctx, async (running, recovery) => {
        const { botId, accountId, replaceUnreadable } = input
        if (!running && !replaceUnreadable) {
          return { ok: false, error: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
        }
        if (running && accountId !== undefined && !running.isListed(input, accountId)) {
          return { ok: true, value: { status: 'refused', reason: 'gone' } }
        }
        const before = accountId === undefined ? undefined : running?.loginOf(botId, accountId)
        const started = beginSignIn(ctx, input, before)
        if (started) {
          const ref = { botId, signIn: started.signIn, by: byOf(ctx) }
          const { signIns } = ctx.runtime.parts.bots.chatAppHostLifecycle!
          endSignInWithAccess(ctx, {
            ownerConnects: true,
            isOpen: () => signIns.isOpen(ref),
            end: () => signIns.stop(ref)
          })
          return { ok: true, value: started }
        }
        const ended = new AbortController()
        let isOpen = true
        endSignInWithAccess(ctx, {
          ownerConnects: true,
          isOpen: () => isOpen,
          end: () => ended.abort()
        })
        const { signal } = ended
        try {
          const value = await connectAccount(ctx, running, recovery, input, { signal })
          return { ok: true, value }
        } finally {
          isOpen = false
        }
      })
  }),
  defineMethod({
    name: 'bots.plugin.signIn',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginSignIn,
    handler: ({ answer, ...signIn }, ctx) =>
      pluginRpc.withSetupHost<
        ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn
      >(ctx, async () => {
        const { signIns } = ctx.runtime.parts.bots.chatAppHostLifecycle!
        return { ok: true, value: signIns.read({ ...signIn, by: byOf(ctx) }, answer) }
      })
  }),
  defineMethod({
    name: 'bots.plugin.stopSignIn',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginSignInRef,
    handler: async (signIn, ctx) => {
      ctx.runtime.parts.bots.chatAppHostLifecycle?.signIns.stop({ ...signIn, by: byOf(ctx) })
      return { ok: true as const, value: undefined }
    }
  }),
  defineMethod({
    name: 'bots.plugin.claimState',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost<ConnectorPluginClaim | null>(ctx, async (host) => ({
        ok: true,
        value: host.claimState(botId, accountId)
      }))
  }),
  defineMethod({
    name: 'bots.plugin.retry',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost(ctx, async (host) => {
        await host.retryListed(botId, accountId)
        return { ok: true, value: undefined }
      })
  }),
  defineMethod({
    name: 'bots.plugin.disconnect',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: TEAMMATE,
    params: BotPluginAccountRef,
    handler: ({ botId, accountId }, ctx) =>
      pluginRpc.withHost(ctx, async (host) => {
        try {
          await host.disconnectListed(botId, accountId)
        } catch (error) {
          console.warn('[chat-apps] could not remove an account', error)
          return { ok: false, error: 'The login could not be deleted. Try again.' }
        }
        // Its people go with it. Here too, for an account whose login is gone already.
        await ctx.runtime.parts.bots.records.update(botId, (bot) => ({
          pluginAccounts: botPluginAccounts(bot).filter(({ id }) => id !== accountId)
        }))
        return { ok: true, value: undefined }
      })
  }),
  defineMethod({
    name: 'bots.plugin.people',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: BotPluginPeople,
    handler: ({ botId, accountId, query }, ctx) =>
      pluginRpc.withHost<ConnectorTelegramPeopleResult>(ctx, async (host) => {
        const people = (await host.people(botId, accountId, query)).map(
          ({ id, name, handle, bot }) => ({
            userId: id,
            name: handle && name ? `${name} (${handle})` : name || handle || id,
            ...(bot ? { app: true as const } : {})
          })
        )
        return { ok: true, value: { people } }
      })
  })
]
