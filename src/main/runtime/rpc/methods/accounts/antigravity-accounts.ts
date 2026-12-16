import { isAbsolute } from 'node:path'
import { defineMethod, defineStreamingMethod, type RpcContext, notShared } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import * as paramsSchema from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { AntigravityChatAuthConfigSchema } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { pruneRemovedAgyCooldownsOnStore } from '../../../../providers/accounts/automatic-switch-source-recording'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import * as chatBackend from './antigravity-chat-backend'
import * as chatRoute from '../../../../antigravity/antigravity-chat-route'
import { readyAntigravityHostAcpVersion } from '../../../../antigravity/antigravity-host-acp'
import { reconcileAgyLoginWatchAfterInAppSignIn } from '../../../../antigravity/agy-login-change-watch'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import * as chatSignIn from '../../../../antigravity/antigravity-chat-sign-in'
import * as loginChange from './agy-login-change'
import { selectAntigravityAccount } from './antigravity-account-select'
import { prunePausedAccountsOnStore } from '../../../../../shared/settings/paused-accounts'
import { antigravityAccountRenameMethod } from './antigravity-account-rename'
import { antigravityAccountReorderMethod } from './antigravity-account-reorder'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../agent-session/launch/structured-agent-launch-support'
import * as chatAuth from '../../../../antigravity/antigravity-chat-auth-settings'
import * as chatApiKey from '../../../../antigravity/antigravity-chat-api-key'
import { detectAntigravityChatAuth } from '../../../../antigravity/antigravity-chat-auth-detect'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_LOGIN_METHODS } from './antigravity-login-methods'
import { agyGoogleSignInEnv } from '../../../../antigravity/antigravity-chat-credential'
import { assertHostCredentialAuthority } from '../../../../antigravity/agy-launch-credential-authority'
import { withStrictMacOSProbeRunner } from '../../../../antigravity/native-macos-credentials'

type SignInHost = chatSignIn.AntigravityChatSignInHost
const releaseIdleAuthChats = () => chatBackend.releaseIdleAntigravityChats('auth settings')
const restartIdleKeyChats = (runtime: OrcaRuntimeService): Promise<void> =>
  chatRoute.savedChatAuthUsesGeminiApiKey(runtime.requireStore().getSettings().antigravityChatAuth)
    ? chatBackend.releaseIdleAntigravityChats('key')
    : Promise.resolve()
const chatLaunchEnv = (runtime: OrcaRuntimeService) => () =>
  resolveHostStructuredAgentLaunchEnvironment('antigravity', runtime.requireStore().getSettings())
const apiKeyStatus = (runtime: OrcaRuntimeService) =>
  chatApiKey.readAntigravityChatApiKeyStatus(chatLaunchEnv(runtime))

function detectChatAuth(runtime: OrcaRuntimeService) {
  // One environment read serves the key check and the ADC lookup.
  const env = chatLaunchEnv(runtime)()
  const launchEnv = () => env
  return detectAntigravityChatAuth({
    config: () => chatAuth.readAntigravityChatAuthConfig(runtime.requireStore()),
    launchEnv,
    apiKeyStatus: () => chatApiKey.readAntigravityChatApiKeyStatus(launchEnv),
    agyVersion: readyAntigravityHostAcpVersion,
    agySignedOut: chatRoute.lastAntigravityAgySignedOut
  })
}

/** Signs agy in where chats on agy's own home run it, with their environment. */
const agySignInHost = (runtime: OrcaRuntimeService, intent?: string): SignInHost => ({
  agy: async () => {
    // A launch restore that began before this sign-in finishes writing before agy's login can.
    await (await getAntigravityAccountService({ runtime: 'host' })).settled()
    const settings = runtime.requireStore().getSettings()
    const shell = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
    const input = await acpHostBackendInput(
      ANTIGRAVITY_LAUNCH_SPEC,
      shell,
      getProfileUserDataPath(),
      settings
    )
    if (!input || !isAbsolute(input.command)) {
      throw new Error('agy is not installed on this host. Install it, then sign in again.')
    }
    const env = agyGoogleSignInEnv(input.env, input.envToDelete)
    // A login agy keeps elsewhere (another home, store or slot) would be saved as the host's own.
    if (intent === 'changeAccount') {
      await assertHostCredentialAuthority(env, { envToDelete: input.envToDelete })
    }
    // agy's sign-in rewrites the keychain item in place (keeping `cdat`), so unname the old login first.
    await loginChange.forgetAgyLoginRead(true)
    return { command: input.command, env }
  },
  beforeSignedIn: () => {
    loginChange.forgetAgyLogin(runtime, { signedIn: true })
    // A new login with no new selection: idle chats start again on it.
    chatBackend.restartIdleAgyChats({ runtime: 'host' })
  },
  signedIn: async (intent) => {
    const outgoing = intent === 'changeAccount' ? (selectionSignedInOver?.replacing ?? null) : null
    await loginChange.forgetAgyLoginRead()
    if (intent === 'changeAccount') {
      await saveCurrentAgyLogin()
    }
    await reconcileAgyLoginWatchAfterInAppSignIn()
    void loginChange.refreshAntigravityUsageAfterSignIn(runtime, outgoing)
  },
  afterFailedSignIn: () => loginChange.forgetAgyLoginRead()
})

// The selected account the accepted sign-in replaces in agy's login, which the new login takes over
// so launches don't restore the one signed in over.
let selectionSignedInOver: { flowId: string; replacing: string | null } | null = null

/** Keeps agy's current login among the saved accounts, so adding another can't lose it; a host
 *  signed out has nothing to save. */
async function saveCurrentAgyLogin(): Promise<void> {
  const replacing = selectionSignedInOver?.replacing ?? undefined
  selectionSignedInOver = null
  try {
    await (await getAntigravityAccountService({ runtime: 'host' })).addCurrentAccount({ replacing })
  } catch (error) {
    console.warn("[antigravity] agy's current login wasn't saved:", error)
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
  async ({ usageMenu, ...target }: ListTarget, ctx: RpcContext) => {
    const reduced =
      ctx.clientId === 'desktop-renderer' &&
      usageMenu === true &&
      process.platform === 'darwin' &&
      target.runtime === 'host'
    const run = () => getAntigravityAccountService(target).then(operation)
    const state = await (reduced ? withStrictMacOSProbeRunner(run) : run())
    if (target.runtime === 'host' && (mode === 'remove' || state.accounts.length > 0)) {
      prunePausedAccountsOnStore(ctx.runtime.requireStore?.(), 'antigravity', state.accounts)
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
): Promise<ReturnType<typeof apiKeyStatus>> {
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
    // Re-reads the vault quietly; forces a usage fetch only when the active account changed.
    name: 'accounts.antigravityList',
    ...notShared('workspace'),
    params: paramsSchema.AntigravityAccountListParams,
    handler: accountsAnswer((service) => service.listAccounts(), 'sync')
  }),
  defineMethod({
    // Settings' Show account: reading agy's login may raise a keychain dialog, which List avoids.
    name: 'accounts.antigravityReadCurrent',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.readCurrentAccount(), 'sync')
  }),
  defineMethod({
    name: 'accounts.antigravityAddCurrent',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.addCurrentAccount(), 'sync')
  }),
  defineMethod({
    name: 'accounts.antigravitySelect',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityAccountSelectParams,
    handler: (params, ctx) => selectAntigravityAccount(params, ctx.runtime)
  }),
  defineMethod({
    // The window that switched shows no pane for these: the host moves them by its rule.
    name: 'accounts.antigravityMoveUnheldTerminals',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityUnheldTerminalsParams,
    handler: (move, ctx) => ctx.runtime.moveUnheldAntigravityTerminals(move)
  }),
  defineMethod({
    name: 'accounts.antigravityRemove',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityAccountMutationParams,
    handler: ({ target, accountId }, ctx) =>
      accountsAnswer(
        (service) =>
          service.removeAccount(accountId).then((state) => {
            ctx.runtime.getUsageRateLimits?.()?.deleteAccountReadings('antigravity', accountId)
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
    params: paramsSchema.AntigravityChatSignInStartParams,
    handler: async ({ intent }, ctx) => {
      const owner = signInOwner(ctx)
      // Adding an account replaces agy's login, so the one it has is saved first, without an email
      // when Google won't name it; a failed save refuses the sign-in rather than lose that login.
      const host = agySignInHost(ctx.runtime, intent)
      if (intent !== 'changeAccount') {
        return chatSignIn.startAntigravityChatSignIn(host, owner, intent)
      }
      const accounts = await getAntigravityAccountService({ runtime: 'host' })
      let held = await accounts.listAccounts()
      const cur = held.currentAccount
      // One Google won't name that expired with nothing to renew it can't sign in again.
      const dead = cur && !cur.identityKnown && cur.cannotRefresh && cur.expiredAt !== undefined
      if (cur && !dead) {
        held = await accounts.addCurrentAccount({ keepUnidentified: true })
      }
      const replacing =
        cur && held.activeAccountId && held.activeAccountId === held.selectedAccountId
          ? held.activeAccountId
          : null
      const started = chatSignIn.startAntigravityChatSignIn(host, owner, intent)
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
    params: paramsSchema.AntigravityChatSignInFlowParams,
    handler: async ({ flowId }, ctx) =>
      chatSignIn.cancelAntigravityChatSignIn(signInOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInComplete',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityChatSignInCompleteParams,
    handler: async ({ flowId, callbackUrl }, ctx) =>
      chatSignIn.completeAntigravityChatSignIn(signInOwner(ctx), flowId, callbackUrl)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthGet',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) => chatAuth.readAntigravityChatAuthConfig(ctx.runtime.requireStore())
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthApply',
    ...notShared('accounts-admin'),
    params: AntigravityChatAuthConfigSchema,
    handler: (cfg, ctx) =>
      chatAuth.applyAntigravityChatAuthConfig(ctx.runtime.requireStore(), cfg, releaseIdleAuthChats)
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyStatus',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) => apiKeyStatus(ctx.runtime)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthDetect',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) => {
      chatBackend.readAgySignInInBackground(ctx.runtime)
      return detectChatAuth(ctx.runtime)
    }
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeySave',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityChatApiKeySaveParams,
    handler: ({ apiKey }, ctx) =>
      applyApiKeyChange(ctx.runtime, () => chatApiKey.storeAntigravityChatApiKey(apiKey), true)
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyClear',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) =>
      applyApiKeyChange(ctx.runtime, chatApiKey.clearAntigravityChatApiKey, false)
  })
] as const
