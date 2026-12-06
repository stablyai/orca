import { defineMethod, defineStreamingMethod, type RpcContext, notShared } from '../../core'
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
import * as chatBackend from './antigravity-chat-backend'
import * as chatRoute from '../../../../antigravity/antigravity-chat-route'
import { readyAntigravityHostAcpVersion } from '../../../../antigravity/antigravity-host-acp'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import * as chatSignIn from '../../../../antigravity/antigravity-chat-sign-in'
import * as loginChange from './agy-login-change'
import { selectAntigravityAccount } from './antigravity-account-select'
import { antigravityAccountRenameMethod } from './antigravity-account-rename'
import { antigravityAccountReorderMethod } from './antigravity-account-reorder'
import { antigravityAccountProxyMethod } from './antigravity-account-proxy'
import {
  createIsolatedAgySignInHost,
  resolveIsolatedSignInPlan
} from './antigravity-isolated-sign-in-host'
import { removeAntigravityIsolatedProfile } from '../../../../antigravity/antigravity-isolated-profile'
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
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { ANTIGRAVITY_LOGIN_METHODS } from './antigravity-login-methods'

const stopLiveChats = () => stopStructuredAgentChats('antigravity', 'Antigravity')
const restartLiveKeyChats = (runtime: OrcaRuntimeService): Promise<void> =>
  chatRoute.savedChatAuthUsesGeminiApiKey(runtime.requireStore().getSettings().antigravityChatAuth)
    ? stopLiveChats().catch((e: unknown) => console.warn('[antigravity] chats kept old key:', e))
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
    agySignedOut: chatRoute.lastAntigravityAgySignedOut
  })
}

/** The caller a sign-in belongs to, as its transport proved it; one it can't name gets none. */
function signInOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign Antigravity in.')
  }
  return rpcCallerOperationKey(caller)
}

type AccountService = Awaited<ReturnType<typeof getAntigravityAccountService>>

const accountsAnswer =
  (
    operation: (service: AccountService) => ReturnType<AccountService['listAccounts']>,
    syncUsage = false
  ) =>
  async (target: Parameters<typeof getAntigravityAccountService>[0], ctx: RpcContext) => {
    const state = await operation(await getAntigravityAccountService(target))
    if (syncUsage) {
      void loginChange.syncAntigravityUsageAfterAccountMutation(ctx.runtime, target)
    }
    return chatBackend.withAntigravityChatBackend(ctx.runtime, target, state)
  }

async function applyApiKeyChange(
  runtime: OrcaRuntimeService,
  mutate: () => Promise<void>
): Promise<ReturnType<typeof apiKeyStatus>> {
  await mutate()
  chatRoute.onAntigravityChatApiKeyChanged()
  agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
  antigravityChatSignIn.set({ ...antigravityChatSignIn.get().value })
  await restartLiveKeyChats(runtime)
  return apiKeyStatus(runtime)
}

export const ANTIGRAVITY_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.antigravityList',
    ...notShared('workspace'),
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.listAccounts())
  }),
  defineMethod({
    // Settings' Show account: reading agy's login may raise a keychain dialog, which List avoids.
    name: 'accounts.antigravityReadCurrent',
    ...notShared('accounts-admin'),
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.readCurrentAccount(), true)
  }),
  defineMethod({
    name: 'accounts.antigravityAddCurrent',
    ...notShared('accounts-admin'),
    params: AntigravityAccountTargetParams,
    handler: accountsAnswer((service) => service.addCurrentAccount(), true)
  }),
  defineMethod({
    name: 'accounts.antigravitySelect',
    ...notShared('accounts-admin'),
    params: AntigravityAccountSelectParams,
    handler: (params, ctx) => selectAntigravityAccount(params, ctx.runtime)
  }),
  defineMethod({
    // The window that switched shows no pane for these: the host moves them by its rule.
    name: 'accounts.antigravityMoveUnheldTerminals',
    ...notShared('accounts-admin'),
    params: AntigravityUnheldTerminalsParams,
    handler: (move, ctx) => ctx.runtime.moveUnheldAntigravityTerminals(move)
  }),
  defineMethod({
    name: 'accounts.antigravityRemove',
    ...notShared('accounts-admin'),
    params: AntigravityAccountMutationParams,
    handler: async ({ target, accountId }, ctx) => {
      if (target.runtime === 'host') {
        const pinnedBots = (ctx.runtime.bots?.list() ?? []).filter(
          (bot) => bot.antigravityAccountId === accountId
        )
        if (pinnedBots.length > 0) {
          const names = pinnedBots.map((bot) => bot.name).join(', ')
          throw new Error(
            `Cannot remove this Antigravity account while it is pinned to ${names}. Unpin or reassign those bots first.`
          )
        }
      }
      return accountsAnswer(
        (service) =>
          service.removeAccount(accountId).then(async (state) => {
            chatBackend.evictRemovedAgyAccount(target, accountId, state)
            if (target.runtime === 'host') {
              await removeAntigravityIsolatedProfile(getProfileUserDataPath(), accountId)
            }
            return state
          }),
        true
      )(target, ctx)
    }
  }),
  antigravityAccountRenameMethod,
  antigravityAccountReorderMethod,
  antigravityAccountProxyMethod,
  defineMethod({
    name: 'accounts.antigravityChatSignInStart',
    ...notShared('accounts-admin'),
    params: AntigravityChatSignInStartParams,
    handler: async ({ intent, reauthAccountId, proxyUrl, proxyBypassRules }, ctx) => {
      const owner = signInOwner(ctx)
      const plan = await resolveIsolatedSignInPlan({
        reauthAccountId,
        proxyUrl,
        proxyBypassRules
      })
      return chatSignIn.startAntigravityChatSignIn(
        createIsolatedAgySignInHost(
          ctx.runtime,
          { reauthAccountId, proxyUrl, proxyBypassRules },
          plan
        ),
        owner,
        intent
      )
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
    params: AntigravityChatSignInFlowParams,
    handler: async ({ flowId }, ctx) =>
      chatSignIn.cancelAntigravityChatSignIn(signInOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'accounts.antigravityChatSignInComplete',
    ...notShared('accounts-admin'),
    params: AntigravityChatSignInCompleteParams,
    handler: async ({ flowId, callbackUrl }, ctx) =>
      chatSignIn.completeAntigravityChatSignIn(signInOwner(ctx), flowId, callbackUrl)
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthGet',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) => readAntigravityChatAuthConfig(ctx.runtime.requireStore())
  }),
  defineMethod({
    name: 'accounts.antigravityChatAuthApply',
    ...notShared('accounts-admin'),
    params: AntigravityChatAuthConfigSchema,
    handler: (config, ctx) =>
      applyAntigravityChatAuthConfig(ctx.runtime.requireStore(), config, stopLiveChats)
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
    params: AntigravityChatApiKeySaveParams,
    handler: ({ apiKey }, ctx) =>
      applyApiKeyChange(ctx.runtime, () => storeAntigravityChatApiKey(apiKey))
  }),
  defineMethod({
    name: 'accounts.antigravityChatApiKeyClear',
    ...notShared('accounts-admin'),
    params: null,
    handler: (_, ctx) => applyApiKeyChange(ctx.runtime, clearAntigravityChatApiKey)
  })
] as const
