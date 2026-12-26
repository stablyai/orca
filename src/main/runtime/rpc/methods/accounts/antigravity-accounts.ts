import { defineMethod, defineStreamingMethod, type RpcContext, notShared } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import * as paramsSchema from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import { AntigravityChatAuthConfigSchema } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { pruneRemovedAgyCooldownsOnStore } from '../../../../providers/accounts/automatic-switch-source-recording'
import { getAntigravityAccountService } from '../../../../antigravity/accounts/native-account-host'
import { antigravityLoginIsDead } from '../../../../antigravity/accounts/native-account-state'
import * as chatBackend from './antigravity-chat-backend'
import * as chatRoute from '../../../../antigravity/chat/antigravity-chat-route'
import { readyAntigravityHostAcpVersion } from '../../../../antigravity/acp/antigravity-host-acp'
import { antigravityChatSignIn } from '../../../../antigravity/chat/antigravity-chat-account'
import { agentModelCatalogStore } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import * as chatSignIn from '../../../../antigravity/chat/antigravity-chat-sign-in'
import { waitAntigravityChatSignIn } from '../../../../antigravity/chat/antigravity-chat-sign-in-wait'
import * as loginChange from './agy-login-change'
import { selectAntigravityAccount } from './antigravity-account-select'
import { prunePausedAccountsOnStore } from '../../../../../shared/settings/paused-accounts'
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
import { ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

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
// The last Start, which the next one waits out.
let signInStarts: Promise<unknown> = Promise.resolve()
// What clients wait for a Start, less time for its answer to reach them.
const START_ANSWER_MS = ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS - 10_000

/** Keeps agy's current login among the saved accounts, so adding another can't lose it. */
async function saveCurrentAgyLogin(): Promise<void> {
  const replacing = selectionSignedInOver?.replacing ?? undefined
  selectionSignedInOver = null
  await (await getAntigravityAccountService({ runtime: 'host' })).addCurrentAccount({ replacing })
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
    handler: async ({ intent, signInAgain }, ctx) => {
      const owner = signInOwner(ctx)
      // A client that left (Ctrl+C) or stopped waiting gets no save, and no flow it could never
      // finish or cancel.
      const answerBy = Date.now() + START_ANSWER_MS
      const stillAsked = (): void => {
        ctx.signal?.throwIfAborted()
        if (Date.now() >= answerBy) {
          throw new Error('Antigravity sign-in took too long to start. Try again.')
        }
      }
      // A plain sign-in replaces agy's login without saving it; a phone offers only Add account.
      if (ctx.clientKind === 'mobile' && intent !== 'changeAccount') {
        throw new Error('A phone can only add Antigravity accounts.')
      }
      // One Start at a time: the next asks whether a flow holds agy's login only once the one
      // saving that login has started its flow or failed, so a Start that's refused saves nothing.
      const start = signInStarts.then(async () => {
        // agy on gcloud ignores its Google login, so an added account would go unused. Settings
        // hides Add there, but shows it when its list couldn't read the mode in time. Read at this
        // Start's turn, since the mode can change while it waits.
        if (intent === 'changeAccount' && (await chatBackend.agyLaunchUsesAdc(ctx.runtime))) {
          throw new Error('This host uses gcloud. Unset AGY_ADC_AUTH to add a Google account.')
        }
        stillAsked()
        // Adding an account replaces agy's login, so the one it has is saved first, without an
        // email when Google won't name it; a failed save refuses the sign-in rather than lose that
        // login. A running flow already saved that login, and agy's may now be the one that flow
        // signs in to, so Start only rejoins or refuses that flow.
        const host = agySignInHost(ctx.runtime, intent)
        if (intent !== 'changeAccount' || chatSignIn.antigravitySignInHoldsNativeLogin()) {
          return chatSignIn.startAntigravityChatSignIn(host, owner, intent, signInAgain)
        }
        const accounts = await getAntigravityAccountService({ runtime: 'host' })
        let held = await accounts.listAccounts()
        const cur = held.currentAccount
        const expired = Boolean(cur && antigravityLoginIsDead(cur))
        if (cur && !expired) {
          stillAsked()
          held = await accounts.addCurrentAccount({ keepUnidentified: true })
        }
        const replacing =
          cur && held.activeAccountId && held.activeAccountId === held.selectedAccountId
            ? held.activeAccountId
            : null
        stillAsked()
        const repeat = Boolean(signInAgain || expired)
        const started = chatSignIn.startAntigravityChatSignIn(host, owner, intent, repeat)
        // A refused request throws above, and one that rejoins the running flow keeps its record.
        if (selectionSignedInOver?.flowId !== started.flowId) {
          selectionSignedInOver = { flowId: started.flowId, replacing }
        }
        return started
      })
      signInStarts = start.catch(() => {})
      return start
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
    // The Subscribe stream as a long poll, for clients that cannot read streams (the CLI).
    name: 'accounts.antigravityChatSignInWait',
    ...notShared('accounts-admin'),
    params: paramsSchema.AntigravityChatSignInWaitParams,
    handler: async ({ flowId, afterRevision }, ctx) =>
      waitAntigravityChatSignIn(signInOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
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
