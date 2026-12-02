import { isAbsolute } from 'node:path'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  AntigravityAccountMutationParams,
  AntigravityAccountSelectParams,
  AntigravityAccountTargetParams,
  AntigravityUnheldTerminalsParams,
  AntigravityChatApiKeySaveParams,
  AntigravityChatSignInCompleteParams,
  AntigravityChatSignInFlowParams,
  AntigravityChatSignInStartParams
} from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { AntigravityChatAuthConfigSchema } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { getAntigravityAccountService } from '../../../../antigravity/native-account-host'
import type { AntigravityAccountSelectResult } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  readAgySignInInBackground,
  restartIdleAgyChats,
  withAntigravityChatBackend
} from './antigravity-chat-backend'
import {
  lastAntigravityAgySignedOut,
  onAntigravityChatApiKeyChanged,
  savedChatAuthUsesGeminiApiKey
} from '../../../../antigravity/antigravity-chat-route'
import { readyAntigravityHostAcpVersion } from '../../../../antigravity/antigravity-host-acp'
import { reconcileAgyLoginWatchAfterInAppSignIn } from '../../../../antigravity/agy-login-change-watch'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  cancelAntigravityChatSignIn,
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn,
  subscribeAntigravityChatSignIn
} from '../../../../antigravity/antigravity-chat-sign-in'
import {
  forgetAgyLogin,
  refreshAntigravityUsageAfterSignIn,
  syncAntigravityUsageAfterAccountMutation
} from './agy-login-change'
import { selectAntigravityAccount } from './antigravity-account-select'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../../agent-session/launch/structured-agent-launch-support'
import {
  countStructuredAgentChats,
  stopStructuredAgentChats
} from '../../../agent-session/lifecycle/structured-agent-chat-stop'

import {
  readAntigravityChatAuthConfig,
  applyAntigravityChatAuthConfig
} from '../../../../antigravity/antigravity-chat-auth-settings'
import {
  clearAntigravityChatApiKey,
  readAntigravityChatApiKeyStatus,
  storeAntigravityChatApiKey
} from '../../../../antigravity/antigravity-chat-api-key'
import { detectAntigravityChatAuth } from '../../../../antigravity/antigravity-chat-auth-detect'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { AntigravityChatSignInHost } from '../../../../antigravity/antigravity-chat-sign-in'
import { ANTIGRAVITY_LOGIN_METHODS } from './antigravity-login-methods'
import { agyGoogleSignInEnv } from '../../../../antigravity/antigravity-chat-credential'

const stopLiveChats = () => stopStructuredAgentChats('antigravity', 'Antigravity')

// Running chats hold the old key until they start again; unrelated auth methods keep running.
const restartLiveKeyChats = (runtime: OrcaRuntimeService): Promise<void> =>
  savedChatAuthUsesGeminiApiKey(runtime.requireStore().getSettings().antigravityChatAuth)
    ? stopLiveChats().catch((error: unknown) =>
        console.warn('[antigravity] chats kept the previous key:', error)
      )
    : Promise.resolve()

const chatLaunchEnv = (runtime: OrcaRuntimeService) => () =>
  resolveHostStructuredAgentLaunchEnvironment('antigravity', runtime.requireStore().getSettings())

const apiKeyStatus = (runtime: OrcaRuntimeService) =>
  readAntigravityChatApiKeyStatus(chatLaunchEnv(runtime))

function detectChatAuth(runtime: OrcaRuntimeService) {
  // One environment read serves the key check and the ADC lookup. It serves the shell capture
  // chats launch from, refreshed in the background at most every 10s; it waits only for the
  // first capture after a start, so a GEMINI_API_KEY exported by the profile is seen.
  const env = chatLaunchEnv(runtime)()
  const launchEnv = () => env
  return detectAntigravityChatAuth({
    config: () => readAntigravityChatAuthConfig(runtime.requireStore()),
    launchEnv,
    apiKeyStatus: () => readAntigravityChatApiKeyStatus(launchEnv),
    liveChats: () => countStructuredAgentChats('antigravity'),
    agyVersion: readyAntigravityHostAcpVersion,
    agySignedOut: lastAntigravityAgySignedOut
  })
}

/** Signs agy in where chats on agy's own home run it, with their environment. */
const agySignInHost = (runtime: OrcaRuntimeService): AntigravityChatSignInHost => ({
  agy: async () => {
    // A launch restore that began before this sign-in finishes writing before agy's login can.
    await (await getAntigravityAccountService({ runtime: 'host' })).settled()
    const settings = runtime.requireStore().getSettings()
    const shellEnv = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
    const input = await acpHostBackendInput(
      ANTIGRAVITY_LAUNCH_SPEC,
      shellEnv,
      getProfileUserDataPath(),
      settings
    )
    if (!input || !isAbsolute(input.command)) {
      throw new Error('agy is not installed on this host. Install it, then sign in again.')
    }
    return { command: input.command, env: agyGoogleSignInEnv(input.env, input.envToDelete) }
  },
  beforeSignedIn: () => {
    forgetAgyLogin(runtime, { signedIn: true })
    // A new login with no new selection: idle chats start again on it.
    restartIdleAgyChats({ runtime: 'host' })
  },
  signedIn: async (intent) => {
    const outgoing = intent === 'changeAccount' ? (selectionSignedInOver?.replacing ?? null) : null
    if (intent === 'changeAccount') {
      await saveCurrentAgyLogin()
    }
    await reconcileAgyLoginWatchAfterInAppSignIn()
    await refreshAntigravityUsageAfterSignIn(runtime, outgoing)
  }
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

/** Runs `operation` on the target's accounts and adds where new chats run. */
const accountsAnswer =
  (
    operation: (service: AccountService) => ReturnType<AccountService['listAccounts']>,
    syncUsage = false
  ) =>
  async (target: Parameters<typeof getAntigravityAccountService>[0], ctx: RpcContext) => {
    const state = await operation(await getAntigravityAccountService(target))
    if (syncUsage) {
      await syncAntigravityUsageAfterAccountMutation(ctx.runtime, target)
    }
    return withAntigravityChatBackend(ctx.runtime, target, state)
  }

async function applyApiKeyChange(
  runtime: OrcaRuntimeService,
  mutate: () => Promise<void>
): Promise<ReturnType<typeof apiKeyStatus>> {
  await mutate()
  onAntigravityChatApiKeyChanged()
  agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
  antigravityChatSignIn.set({ ...antigravityChatSignIn.get().value })
  await restartLiveKeyChats(runtime)
  return apiKeyStatus(runtime)
}

export const ANTIGRAVITY_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.antigravityList',
    permission: 'workspace',
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.listAccounts())
  }),
  defineMethod({
    // Settings' Show account: reading agy's login may raise a keychain dialog, which List avoids.
    name: 'accounts.antigravityReadCurrent',
    permission: 'accounts-admin',
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.readCurrentAccount(), true)
  }),
  defineMethod({
    name: 'accounts.antigravityAddCurrent',
    permission: 'accounts-admin',
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.addCurrentAccount(), true)
  }),
  defineMethod({
    name: 'accounts.antigravitySelect',
    permission: 'accounts-admin',
    params: AntigravityAccountSelectParams,
    handler: (params, ctx): Promise<AntigravityAccountSelectResult> =>
      selectAntigravityAccount(params, ctx.runtime)
  }),
  defineMethod({
    // The window that switched shows no pane for these: the host moves them by its rule.
    name: 'accounts.antigravityMoveUnheldTerminals',
    permission: 'accounts-admin',
    params: AntigravityUnheldTerminalsParams,
    handler: (move, ctx) => ctx.runtime.moveUnheldAntigravityTerminals(move)
  }),
  defineMethod({
    name: 'accounts.antigravityRemove',
    permission: 'accounts-admin',
    params: AntigravityAccountMutationParams,
    handler: ({ target, accountId }, ctx) =>
      accountsAnswer((service) => service.removeAccount(accountId), true)(target, ctx)
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInStart',
    permission: 'accounts-admin',
    params: AntigravityChatSignInStartParams,
    handler: async ({ intent }, ctx) => {
      const owner = signInOwner(ctx)
      // Adding an account replaces agy's login, so the one it has is saved first, without an email
      // when Google won't name it; a failed save refuses the sign-in rather than lose that login.
      if (intent === 'changeAccount') {
        const accounts = await getAntigravityAccountService({ runtime: 'host' })
        let held = await accounts.listAccounts()
        const current = held.currentAccount
        // One Google won't name that expired with nothing to renew it can't sign in again: kept, it
        // would only be a row that never works. Already saved, it is still the one replaced.
        const dead =
          current &&
          !current.identityKnown &&
          current.cannotRefresh &&
          current.expiredAt !== undefined
        if (current && !dead) {
          held = await accounts.addCurrentAccount({ keepUnidentified: true })
        }
        const replacing =
          current && held.activeAccountId && held.activeAccountId === held.selectedAccountId
            ? held.activeAccountId
            : null
        const started = startAntigravityChatSignIn(agySignInHost(ctx.runtime), owner, intent)
        // A refused request throws above, and one that rejoins the running flow keeps its record.
        if (selectionSignedInOver?.flowId !== started.flowId) {
          selectionSignedInOver = { flowId: started.flowId, replacing }
        }
        return started
      }
      return startAntigravityChatSignIn(agySignInHost(ctx.runtime), owner, intent)
    }
  }),
  defineStreamingMethod({
    name: 'accounts.antigravityChatSignInSubscribe',
    permission: 'accounts-admin',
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
      dispose = subscribeAntigravityChatSignIn(() => emit(readAntigravityChatSignInStatus(owner)))
      emit(readAntigravityChatSignInStatus(owner))
      readAgySignInInBackground(ctx.runtime)
    }
  }),
  ...ANTIGRAVITY_LOGIN_METHODS,
  defineMethod({
    name: 'accounts.antigravityChatSignInCancel',
    permission: 'accounts-admin',
    params: AntigravityChatSignInFlowParams,
    handler: async ({ flowId }, ctx) => cancelAntigravityChatSignIn(signInOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInComplete',
    permission: 'accounts-admin',
    params: AntigravityChatSignInCompleteParams,
    handler: async ({ flowId, callbackUrl }, ctx) =>
      completeAntigravityChatSignIn(signInOwner(ctx), flowId, callbackUrl)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthGet',
    permission: 'accounts-admin',
    params: null,
    handler: (_, ctx) => readAntigravityChatAuthConfig(ctx.runtime.requireStore())
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthApply',
    permission: 'accounts-admin',
    params: AntigravityChatAuthConfigSchema,
    handler: (config, ctx) =>
      applyAntigravityChatAuthConfig(ctx.runtime.requireStore(), config, stopLiveChats)
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyStatus',
    permission: 'accounts-admin',
    params: null,
    handler: (_, ctx) => apiKeyStatus(ctx.runtime)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthDetect',
    permission: 'accounts-admin',
    params: null,
    handler: (_, ctx) => {
      readAgySignInInBackground(ctx.runtime)
      return detectChatAuth(ctx.runtime)
    }
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeySave',
    permission: 'accounts-admin',
    params: AntigravityChatApiKeySaveParams,
    handler: ({ apiKey }, ctx) =>
      applyApiKeyChange(ctx.runtime, () => storeAntigravityChatApiKey(apiKey))
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyClear',
    permission: 'accounts-admin',
    params: null,
    handler: (_, ctx) => applyApiKeyChange(ctx.runtime, clearAntigravityChatApiKey)
  })
] as const
