import { defineMethod, defineStreamingMethod, type RpcContext, notShared } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import * as paramsSchema from '#shared/rpc-contract/accounts/antigravity-accounts-params'
import { AntigravityChatAuthConfigSchema } from '#shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { pruneRemovedAgyCooldownsOnStore } from '../../../../providers/accounts/automatic-switch-source-recording'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import { antigravityLoginIsDead } from '../../../../antigravity/accounts/native-account-state'
import { createVaultMutationLock } from '../../../../antigravity/accounts/native-account-rename'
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

function detectChatAuth(runtime: OrcaRuntimeService, mobile?: { verifySavedKey: boolean }) {
  // One environment read serves the key check and the ADC lookup.
  const env = chatLaunchEnv(runtime)()
  const launchEnv = () => env
  return detectAntigravityChatAuth({
    config: () => chatAuth.readAntigravityChatAuthConfig(runtime.parts.host.requireStore()),
    launchEnv,
    recoverStrandedLogin: !mobile,
    apiKeyStatus: () =>
      chatApiKey.readAntigravityChatApiKeyStatus(launchEnv, mobile?.verifySavedKey),
    agyVersion: readyAntigravityHostAcpVersion,
    agySignedOut: chatRoute.lastAntigravityAgySignedOut
  })
}

function mobileAvailability(detected: paramsSchema.AntigravityChatAuthDetection) {
  const gateway = detected.gateway?.available === true
  return {
    google: gateway || detected.googleSignIn.personal,
    apiKey: detected.apiKey.available,
    gateway
  }
}

async function mobileRouteStillAvailable(
  runtime: OrcaRuntimeService,
  detected: paramsSchema.AntigravityChatAuthDetection,
  keyRevision: number | null
): Promise<boolean> {
  if (keyRevision !== null) {
    const key = await apiKeyStatus(runtime)
    // An unreadable file must not stand in for a vanished environment fallback.
    return (
      keyRevision === chatRoute.antigravityAgyOrcaHomeRevision() &&
      (key.inEnvironment || (detected.apiKey.source === 'saved' && key.saved))
    )
  }
  const fresh = await detectChatAuth(runtime, { verifySavedKey: false })
  const gateway = fresh.gateway?.available === true
  return (
    gateway === Boolean(detected.gateway?.available) && (gateway || fresh.googleSignIn.personal)
  )
}

const agySignInHost = (runtime: OrcaRuntimeService, intent?: string) =>
  createAgySignInHost(
    runtime,
    {
      readReplacing: () => selectionSignedInOver?.replacing ?? null,
      clear: () => {
        selectionSignedInOver = null
      },
      saveCurrent: saveCurrentAgyLogin
    },
    intent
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
    const run = () => getAntigravityAccountService(target).then(operation)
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

// Hold the same lock from key mutation through revision publication, or from recheck through flush.
const withGeminiKey = createVaultMutationLock()

async function applyApiKeyChange(
  runtime: OrcaRuntimeService,
  mutate: () => Promise<void>,
  saved: boolean
): ReturnType<typeof apiKeyStatus> {
  await withGeminiKey(async () => {
    await mutate()
    chatRoute.onAntigravityChatApiKeyChanged()
  })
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
    handler: accountsAnswer((service) => service.readCurrentAccount(), 'sync')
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
      { intent, signInAgain },
      ctx
    ): Promise<RpcResultByMethod['accounts.antigravityChatSignInStart']> => {
      const owner = signInOwner(ctx)
      // Adding an account replaces agy's login, so the one it has is saved first unless the user
      // removed it, without an email when Google won't name it; a failed save refuses the sign-in
      // rather than lose that login.
      const host = agySignInHost(ctx.runtime, intent)
      if (intent !== 'changeAccount') {
        return chatSignIn.startAntigravityChatSignIn(host, owner, intent, signInAgain)
      }
      const accounts = await getAntigravityAccountService({ runtime: 'host' })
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
    name: 'accounts.antigravityChatMethod',
    ...notShared('accounts-admin'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: paramsSchema.AntigravityChatMethodParams,
    handler: async (
      { method },
      { runtime }
    ): Promise<RpcResultByMethod['accounts.antigravityChatMethod']> => {
      const store = runtime.parts.host.requireStore()
      const current = chatAuth.readAntigravityChatAuthConfig(store)
      // Reject desktop-only configurations before any request can prompt the keychain.
      if (current?.method !== 'oauth-personal' && current?.method !== 'gemini-api-key') {
        return null
      }
      const keyMode = method === 'gemini-api-key'
      const keyRevision = keyMode ? chatRoute.antigravityAgyOrcaHomeRevision() : null
      const detected = await detectChatAuth(runtime, { verifySavedKey: keyMode })
      const state = { method: current.method, ...mobileAvailability(detected) }
      const finish = async (): Promise<paramsSchema.AntigravityChatMethodState> => {
        const saved = chatAuth.readAntigravityChatAuthConfig(store)
        if (saved?.method !== current.method) {
          throw new Error('Antigravity sign-in changed. Try again.')
        }
        if (!method || method === current.method || !(keyMode ? state.apiKey : state.google)) {
          return state
        }
        await chatAuth.applyAntigravityChatAuthConfig(
          store,
          { ...saved, method },
          releaseIdleAuthChats,
          {
            usingEnvironmentKey: keyMode && detected.apiKey.source === 'environment',
            validate: async () => {
              const available = await mobileRouteStillAvailable(runtime, detected, keyRevision)
              if (
                !available ||
                chatAuth.readAntigravityChatAuthConfig(store)?.method !== current.method
              ) {
                throw new Error('Antigravity sign-in changed. Try again.')
              }
            }
          }
        )
        const fresh = await detectChatAuth(runtime, { verifySavedKey: false })
        return { method, ...mobileAvailability(fresh) }
      }
      return keyMode ? withGeminiKey(finish) : finish()
    }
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
