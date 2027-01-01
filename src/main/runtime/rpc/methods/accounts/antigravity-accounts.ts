import { defineMethod, defineStreamingMethod, type RpcContext, notShared } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import * as paramsSchema from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import { AntigravityChatAuthConfigSchema } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { pruneRemovedAgyCooldownsOnStore } from '../../../../providers/accounts/automatic-switch-source-recording'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import { antigravityLoginIsDead } from '../../../../antigravity/accounts/native-account-state'
import * as chatBackend from './antigravity-chat-backend'
import * as chatRoute from '../../../../antigravity/chat/antigravity-chat-route'
import { readyAntigravityHostAcpVersion } from '../../../../antigravity/acp/antigravity-host-acp'
import { antigravityChatSignIn } from '../../../../antigravity/chat/antigravity-chat-account'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import * as chatSignIn from '../../../../antigravity/chat/antigravity-chat-sign-in'
import * as loginChange from './agy-login-change'
import { selectAntigravityAccount } from './antigravity-account-select'
import { prunePausedAccountsOnStore } from '#shared/settings/paused-accounts'
import { antigravityAccountRenameMethod } from './antigravity-account-rename'
import { antigravityAccountReorderMethod } from './antigravity-account-reorder'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../agent-session/launch/structured-agent-launch-support'
import * as chatAuth from '../../../../antigravity/chat/antigravity-chat-auth-settings'
import * as chatApiKey from '../../../../antigravity/chat/antigravity-chat-api-key'
import { detectAntigravityChatAuth } from '../../../../antigravity/chat/antigravity-chat-auth-detect'
import { ANTIGRAVITY_LOGIN_METHODS } from './antigravity-login-methods'
import { withStrictMacOSProbeRunner } from '../../../../antigravity/credentials/native-macos-credentials'
import { createAgySignInHost } from './agy-sign-in-host'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const releaseIdleAuthChats = () => chatBackend.releaseIdleAntigravityChats('auth settings')
const restartIdleKeyChats = (runtime: OrcaRuntimeService): Promise<void> =>
  chatRoute.savedChatAuthUsesGeminiApiKey(
    runtime.parts.host.requireStore().getSettings().antigravityChatAuth
  )
    ? chatBackend.releaseIdleAntigravityChats('key')
    : Promise.resolve()
const chatLaunchEnv = (runtime: OrcaRuntimeService) => () =>
  resolveHostStructuredAgentLaunchEnvironment(
    'antigravity',
    runtime.parts.host.requireStore().getSettings()
  )
const apiKeyStatus = (runtime: OrcaRuntimeService) =>
  chatApiKey.readAntigravityChatApiKeyStatus(chatLaunchEnv(runtime))

function detectChatAuth(runtime: OrcaRuntimeService) {
  // One environment read serves the key check and the ADC lookup.
  const env = chatLaunchEnv(runtime)()
  const launchEnv = () => env
  return detectAntigravityChatAuth({
    config: () => chatAuth.readAntigravityChatAuthConfig(runtime.parts.host.requireStore()),
    launchEnv,
    apiKeyStatus: () => chatApiKey.readAntigravityChatApiKeyStatus(launchEnv),
    agyVersion: readyAntigravityHostAcpVersion,
    agySignedOut: chatRoute.lastAntigravityAgySignedOut
  })
}

const agySignInHost = (
  runtime: OrcaRuntimeService,
  intent?: string,
  profile?: chatSignIn.AntigravityChatSignInHost['profile']
) =>
  createAgySignInHost(
    runtime,
    {
      readReplacing: () => selectionSignedInOver?.replacing ?? null,
      clear: () => {
        selectionSignedInOver = null
      },
      saveCurrent: saveCurrentAgyLogin
    },
    intent,
    profile
  )

// The selected account the accepted sign-in replaces in agy's login, which the new login takes over
// so launches don't restore the one signed in over.
let selectionSignedInOver: { flowId: string; replacing: string | null } | null = null

/** Keeps agy's current login among the saved accounts, so adding another can't lose it; a host
 *  signed out has nothing to save. */
async function saveCurrentAgyLogin(): Promise<boolean> {
  const replacing = selectionSignedInOver?.replacing ?? undefined
  selectionSignedInOver = null
  try {
    await (await getAntigravityAccountService({ runtime: 'host' })).addCurrentAccount({ replacing })
    return true
  } catch (error) {
    console.warn("[antigravity] agy's current login wasn't saved:", error)
    return false
  }
}

/** The caller a sign-in belongs to, as its transport proved it; one it can't name gets none. */
function signInOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign Antigravity in.')
  }
  return rpcCallerOperationKey(caller)
}

type AccountService = Awaited<ReturnType<typeof getAntigravityAccountService>>

type ListTarget = Parameters<typeof getAntigravityAccountService>[0] & { usageMenu?: true }

const accountsAnswer =
  (
    operation: (service: AccountService) => ReturnType<AccountService['listAccounts']>,
    mode: 'read' | 'sync' | 'remove' = 'read'
  ) =>
  async (
    { usageMenu, ...target }: ListTarget,
    ctx: RpcContext
  ): Promise<RpcResultByMethod['accounts.antigravityList']> => {
    const reduced =
      ctx.clientId === 'desktop-renderer' &&
      usageMenu === true &&
      process.platform === 'darwin' &&
      target.runtime === 'host'
    const run = async () => {
      const service = await getAntigravityAccountService(target)
      const state = await operation(service)
      return 'systemDefault' in state ? state : service.withSystemDefault(state)
    }
    const state = await (reduced ? withStrictMacOSProbeRunner(run) : run())
    if (target.runtime === 'host' && (mode === 'remove' || state.accounts.length > 0)) {
      prunePausedAccountsOnStore(
        ctx.runtime.parts.host.requireStore(),
        'antigravity',
        state.accounts
      )
    }
    if (mode !== 'read') {
      void loginChange.syncAntigravityUsageAfterAccountMutation(ctx.runtime, target, reduced)
    }
    return reduced ? state : chatBackend.withAntigravityChatBackend(ctx.runtime, target, state)
  }

async function applyApiKeyChange(
  runtime: OrcaRuntimeService,
  mutate: () => Promise<void>,
  saved: boolean
): ReturnType<typeof apiKeyStatus> {
  await mutate()
  chatRoute.onAntigravityChatApiKeyChanged()
  agentModelCatalogStore.expireAgent('antigravity')
  const current = antigravityChatSignIn.get().value
  if (saved) {
    agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
    antigravityChatSignIn.set({ ...current })
  } else {
    antigravityChatSignIn.set({ ...current, invalidation: (current.invalidation ?? 0) + 1 })
  }
  await restartIdleKeyChats(runtime)
  return apiKeyStatus(runtime)
}

export const ANTIGRAVITY_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.antigravityTerminal',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityTerminalParams,
    handler: async ({ home, paneKey }) => {
      const { typedAgyProfile } =
        await import('../../../../antigravity/profiles/agy-terminal-profile')
      return typedAgyProfile(home, paneKey)
    }
  }),
  defineMethod({
    // Re-reads the vault quietly; forces a usage fetch only when the active account changed.
    name: 'accounts.antigravityList',
    ...notShared('workspace'),
    // Saved agy accounts belong to the host whose chats run agy.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: paramsSchema.AntigravityAccountListParams,
    handler: accountsAnswer((service) => service.listAccounts(), 'sync')
  }),
  defineMethod({
    // Settings' Show account: reading agy's login may raise a keychain dialog, which List avoids.
    name: 'accounts.antigravityReadCurrent',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityAccountTargetParams,
    handler: async (target, ctx) => {
      const read = accountsAnswer((service) => service.readCurrentAccount(), 'sync')
      const state = await read(target, ctx)
      if (state.signedOutAccountIds) {
        // The login just read can show its usage now, without another question.
        void ctx.runtime.parts.host.accounts
          .usageRateLimits()
          ?.readAntigravityCliLoginUsage()
          .catch(() => {})
      }
      return state
    }
  }),
  defineMethod({
    name: 'accounts.antigravityAddCurrent',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.addCurrentAccount(), 'sync')
  }),
  defineMethod({
    name: 'accounts.antigravitySelect',
    ...notShared('accounts-admin'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: paramsSchema.AntigravityAccountSelectParams,
    handler: (params, ctx): Promise<RpcResultByMethod['accounts.antigravitySelect']> =>
      selectAntigravityAccount(params, ctx.runtime)
  }),
  defineMethod({
    // The window that switched shows no pane for these: the host moves them by its rule.
    name: 'accounts.antigravityMoveUnheldTerminals',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityUnheldTerminalsParams,
    handler: (move, ctx): Promise<RpcResultByMethod['accounts.antigravityMoveUnheldTerminals']> =>
      ctx.runtime.parts.usageLimits.moveUnheldAntigravityTerminals(move)
  }),
  defineMethod({
    name: 'accounts.antigravityRemove',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityAccountMutationParams,
    handler: (
      { target, accountId },
      ctx
    ): Promise<RpcResultByMethod['accounts.antigravityRemove']> =>
      accountsAnswer(
        (service) =>
          service.removeAccount(accountId).then((state) => {
            ctx.runtime.parts.host.accounts
              .usageRateLimits()
              ?.deleteAccountReadings('antigravity', accountId)
            pruneRemovedAgyCooldownsOnStore(ctx.runtime, target, accountId)
            return chatBackend.evictRemovedAgyAccount(target, accountId, state)
          }),
        'remove'
      )(target, ctx)
  }),
  antigravityAccountRenameMethod,
  antigravityAccountReorderMethod,
  defineMethod({
    name: 'accounts.antigravityChatSignInStart',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityChatSignInStartParams,
    handler: async (
      { intent, signInAgain, accountId },
      ctx
    ): Promise<RpcResultByMethod['accounts.antigravityChatSignInStart']> => {
      const owner = signInOwner(ctx)
      // Adding an account replaces agy's login, so the one it has is saved first unless the user
      // removed it, without an email when Google won't name it; a failed save refuses the sign-in
      // rather than lose that login.
      const accounts = await getAntigravityAccountService({ runtime: 'host' })
      const profile = await accounts.signInProfile(intent, accountId)
      if (accountId && !profile) {
        throw new Error('Antigravity account was not found.')
      }
      const host = agySignInHost(ctx.runtime, intent, profile)
      if (host.profile || intent !== 'changeAccount') {
        return chatSignIn.startAntigravityChatSignIn(host, owner, intent, signInAgain)
      }
      let held = await accounts.listAccounts()
      const cur = held.currentAccount
      const expired = Boolean(cur && antigravityLoginIsDead(cur))
      if (cur && !expired) {
        held = await accounts.addCurrentAccount({ keepUnidentified: true, skipRemoved: true })
      }
      const replacing =
        cur && held.activeAccountId && held.activeAccountId === held.selectedAccountId
          ? held.activeAccountId
          : null
      const repeat = Boolean(signInAgain || expired)
      const started = chatSignIn.startAntigravityChatSignIn(host, owner, intent, repeat)
      // A refused request throws above, and one that rejoins the running flow keeps its record.
      if (selectionSignedInOver?.flowId !== started.flowId) {
        selectionSignedInOver = { flowId: started.flowId, replacing }
      }
      return started
    }
  }),
  defineStreamingMethod({
    name: 'accounts.antigravityChatSignInSubscribe',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, ctx, emit) => {
      // A caller with no identity owns no flow, so it sees every flow as another client's.
      const owner = ctx.caller ? rpcCallerOperationKey(ctx.caller) : ''
      const frame = ctx.requestId ? `:${ctx.requestId}` : ''
      const subscriptionId = `antigravityChatSignIn:${ctx.connectionId ?? 'local'}${frame}`
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      dispose = chatSignIn.subscribeAntigravityChatSignIn(() =>
        emit(chatSignIn.readAntigravityChatSignInStatus(owner))
      )
      emit(chatSignIn.readAntigravityChatSignInStatus(owner))
      chatBackend.readAgySignInInBackground(ctx.runtime)
    }
  }),
  ...ANTIGRAVITY_LOGIN_METHODS,
  defineMethod({
    name: 'accounts.antigravityChatSignInCancel',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityChatSignInFlowParams,
    handler: async (
      { flowId },
      ctx
    ): Promise<RpcResultByMethod['accounts.antigravityChatSignInCancel']> =>
      chatSignIn.cancelAntigravityChatSignIn(signInOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInComplete',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityChatSignInCompleteParams,
    handler: async (
      { flowId, callbackUrl },
      ctx
    ): Promise<RpcResultByMethod['accounts.antigravityChatSignInComplete']> =>
      chatSignIn.completeAntigravityChatSignIn(signInOwner(ctx), flowId, callbackUrl)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthGet',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_, ctx): RpcResultByMethod['accounts.antigravityChatAuthGet'] =>
      chatAuth.readAntigravityChatAuthConfig(ctx.runtime.parts.host.requireStore())
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthApply',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AntigravityChatAuthConfigSchema,
    handler: (cfg, ctx): Promise<RpcResultByMethod['accounts.antigravityChatAuthApply']> =>
      chatAuth.applyAntigravityChatAuthConfig(
        ctx.runtime.parts.host.requireStore(),
        cfg,
        releaseIdleAuthChats
      )
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyStatus',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_, ctx): Promise<RpcResultByMethod['accounts.antigravityChatApiKeyStatus']> =>
      apiKeyStatus(ctx.runtime)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthDetect',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_, ctx): Promise<RpcResultByMethod['accounts.antigravityChatAuthDetect']> => {
      chatBackend.readAgySignInInBackground(ctx.runtime)
      return detectChatAuth(ctx.runtime)
    }
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeySave',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: paramsSchema.AntigravityChatApiKeySaveParams,
    handler: ({ apiKey }, ctx): Promise<RpcResultByMethod['accounts.antigravityChatApiKeySave']> =>
      applyApiKeyChange(ctx.runtime, () => chatApiKey.storeAntigravityChatApiKey(apiKey), true)
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyClear',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_, ctx): Promise<RpcResultByMethod['accounts.antigravityChatApiKeyClear']> =>
      applyApiKeyChange(ctx.runtime, chatApiKey.clearAntigravityChatApiKey, false)
  })
] as const
