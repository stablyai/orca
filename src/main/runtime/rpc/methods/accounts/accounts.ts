import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import { keptSignInAccount } from '../structured-sessions/history/structured-agent-session-item'
import { desktopSelection } from '../../../../providers/accounts/host-account-mutation-queue'
import { manualSwitch } from '../../../agent-session/installation/manual-switch-offer'
import { usageLimitedAgents } from '../../../agent-session/installation/manual-switch-limited-agents'
import { KEPT_CHAT_METHODS } from './kept-chat-methods'
import { ACCOUNT_SELECTION_METHODS, desktop } from './manual-switch-methods'
import { defineMethod, type RpcContext, notShared } from '../../core'
import { ACCOUNT_SUBSCRIPTION_METHOD } from './account-subscription-method'
import { ACCOUNT_RENAME_METHODS } from './account-rename-methods'
import { DATA_ACCOUNT_METHODS } from './data-account-methods'
import { CLAUDE_RESET_GRANT_METHOD } from './claude-reset-grant-method'
import type { OrcadFeature } from '../../startup/orcad-readiness'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import { HostAccountSignInFlows } from '../../../agent-session/environment/host-account-sign-in-flows'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import {
  UsageLimitedAgentsParams,
  ContinueLimitedAgentsParams,
  AccountsUnsubscribeParams,
  BeginClaudeSignInParams,
  FinishClaudeSignInParams,
  AddClaudeFromConfigDirParams,
  AddCodexFromHomeParams,
  ConsumeCodexResetCreditParams,
  type ExplicitUsageRefreshProvider,
  ListAccountsParams,
  RemoveAccountParams,
  SelectAccountParams,
  HostAccountSignInStartParams,
  HostAccountSignInWaitParams,
  HostAccountSignInFlowParams,
  HostAccountSignInCodeParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { HostAccountLaunchEnvParams } from '../../../../../shared/agent-launch/startup/host-account-launch-env'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Why 10s: well under the CLI's 60s request timeout even when several Codex homes probe slowly.
const STALE_USAGE_WAIT_MS = 10_000
const EXPLICIT_CLAUDE_RPC_BUDGET_MS = 25_000

const hostSignIns = new WeakMap<OrcaRuntimeService, HostAccountSignInFlows>()
function hostSignInFlows(runtime: OrcaRuntimeService): HostAccountSignInFlows {
  let flows = hostSignIns.get(runtime)
  if (!flows) {
    flows = new HostAccountSignInFlows((provider, channel, accountId) =>
      runtime.parts.host.accounts.runHostSignIn(provider, channel, accountId)
    )
    hostSignIns.set(runtime, flows)
  }
  return flows
}

/** The caller a sign-in belongs to, as its transport proved it; one it can't name gets none. */
function signInOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot add accounts on this host.')
  }
  return rpcCallerOperationKey(caller)
}

async function refreshExplicitProviderUsage(
  rateLimits: RateLimitService | null,
  provider: ExplicitUsageRefreshProvider
): Promise<void> {
  if (!rateLimits) {
    return
  }
  if (provider === 'claude') {
    const startedAt = Date.now()
    const state = await rateLimits.getState()
    await rateLimits.refreshClaudeForTarget(state.claudeTarget, true)
    // Keep remote explicit refreshes within the 30s RPC timeout while paced inactive reads stream.
    const remaining = Math.min(
      STALE_USAGE_WAIT_MS,
      Math.max(0, EXPLICIT_CLAUDE_RPC_BUDGET_MS - (Date.now() - startedAt))
    )
    const inactive = rateLimits.fetchInactiveClaudeAccountsOnOpen(false, true)
    if (remaining > 0) {
      await withTimeout(inactive, remaining, undefined)
    } else {
      void inactive.catch(() => {})
    }
    return
  }
  if (provider === 'codex') {
    const state = await rateLimits.getState()
    await Promise.all([
      rateLimits.refreshCodexForUser(state.codexTarget),
      rateLimits.fetchInactiveCodexAccountsOnOpen()
    ])
    return
  }
  const byProvider: Record<
    Exclude<ExplicitUsageRefreshProvider, 'claude' | 'codex'>,
    () => Promise<unknown>
  > = {
    antigravity: async () => {
      await rateLimits.refreshAntigravity({ allowDisabled: false })
      void rateLimits.fetchInactiveAntigravityAccountsOnOpen(true).catch(() => {})
    },
    kimi: () => rateLimits.refreshKimi(),
    grok: () => rateLimits.refreshGrok(),
    cursor: () => rateLimits.refreshCursor(),
    copilot: () => rateLimits.refreshCopilot(),
    'opencode-go': () => rateLimits.refreshOpenCodeGo(),
    zcode: () => rateLimits.refreshZcode(),
    deepseek: () => rateLimits.refreshDeepSeek()
  }
  await byProvider[provider]()
}

const ACCOUNT_METHOD_DEFINITIONS = [
  defineMethod({
    name: 'accounts.usageLimitedAgents',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UsageLimitedAgentsParams,
    handler: (params, ctx) =>
      'version' in params
        ? manualSwitch(ctx.runtime, desktop(ctx), params)
        : usageLimitedAgents(ctx.runtime, params)
  }),
  defineMethod({
    name: 'accounts.continueLimitedAgents',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: ContinueLimitedAgentsParams,
    handler: (params, ctx) =>
      'version' in params
        ? manualSwitch(ctx.runtime, desktop(ctx), params)
        : usageLimitedAgents(ctx.runtime, params, params)
  }),
  // Only the owning desktop pushes this host's account launch environment, including WSL.
  defineMethod({
    name: 'accounts.setHostLaunchEnv',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: HostAccountLaunchEnvParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        throw new Error('Only the Orca desktop that owns this host can set its accounts.')
      }
      runtime.parts.host.accounts.setHostLaunchEnv(params)
      return {}
    }
  }),
  // Local only: sign-in opens claude auth login on the execution host.
  defineMethod({
    name: 'accounts.beginClaudeSignIn',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: BeginClaudeSignInParams,
    handler: async (
      params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['accounts.beginClaudeSignIn']> => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      return runtime.parts.host.accounts.beginClaudeSignIn(params)
    }
  }),
  defineMethod({
    name: 'accounts.finishClaudeSignIn',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: FinishClaudeSignInParams,
    handler: async (
      params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['accounts.finishClaudeSignIn']> => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      return runtime.parts.host.accounts.finishClaudeSignIn(params)
    }
  }),
  defineMethod({
    name: 'accounts.cancelClaudeSignIn',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: FinishClaudeSignInParams,
    handler: async (
      params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['accounts.cancelClaudeSignIn']> => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      await runtime.parts.host.accounts.cancelClaudeSignIn(params)
      return {}
    }
  }),
  ...DATA_ACCOUNT_METHODS,
  defineMethod({
    name: 'accounts.list',
    ...notShared('workspace'),
    // The desktop's accounts pane and project pickers target its active runtime, not a workspace's host.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: ListAccountsParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.list']> => {
      // Refresh before replying: unfocused desktop polling and unopened account caches can leave mobile usage stale.
      if (params.refreshProvider) {
        await refreshExplicitProviderUsage(
          runtime.parts.host.accounts.usageRateLimits(),
          params.refreshProvider
        )
      } else if (params.refreshUsage) {
        await runtime.parts.host.accounts.refreshForMobile(params.displayedAccounts)
      } else if (params.refreshStaleUsage) {
        // Slow inactive-account probes keep running; the caller gets what settled in time.
        await withTimeout(
          runtime.parts.host.accounts.refreshForMobileSubscriber(),
          STALE_USAGE_WAIT_MS,
          undefined
        )
      }
      return runtime.parts.host.accounts.getSnapshot()
    }
  }),
  defineMethod({
    name: 'accounts.selectCodex',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SelectAccountParams,
    handler: async ({ accountId }, ctx) =>
      desktopSelection(
        ctx.runtime.parts.host.accounts.selectCodex(accountId),
        accountId,
        desktop(ctx)
      )
  }),
  ...ACCOUNT_SELECTION_METHODS,
  ...KEPT_CHAT_METHODS,
  defineMethod({
    name: 'accounts.consumeCodexResetCredit',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: ConsumeCodexResetCreditParams,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.consumeCodexResetCredit']> =>
      runtime.parts.host.accounts.consumeCodexResetCredit(
        params.idempotencyKey,
        params.expectedScope
      )
  }),
  CLAUDE_RESET_GRANT_METHOD,
  defineMethod({
    name: 'accounts.removeClaude',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RemoveAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.removeClaude']> =>
      runtime.parts.host.accounts.removeClaude(params.accountId)
  }),
  defineMethod({
    name: 'accounts.removeCodex',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: RemoveAccountParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['accounts.removeCodex']> =>
      runtime.parts.host.accounts.removeCodex(params.accountId)
  }),
  ...ACCOUNT_RENAME_METHODS,
  defineMethod({
    name: 'accounts.addClaudeFromConfigDir',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AddClaudeFromConfigDirParams,
    handler: async () => {
      throw new Error(
        'Update the Orca CLI to add accounts. Importing Claude logins is no longer supported.'
      )
    }
  }),
  defineMethod({
    name: 'accounts.addCodexFromHome',
    ...notShared('accounts-admin'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: AddCodexFromHomeParams,
    handler: async (
      params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['accounts.addCodexFromHome']> => {
      if (clientKind !== undefined) {
        throw new Error('Adding Codex accounts is only available on the Orca host runtime.')
      }
      return runtime.parts.host.accounts.addCodexFromHome(params.sourceHome, {
        runtime: params.runtime,
        wslDistro: params.wslDistro ?? null
      })
    }
  }),
  // Credentials stay on this host; the caller opens the page and relays its code (#20009).
  defineMethod({
    name: 'accounts.hostSignInStart',
    ...notShared('accounts-admin'),
    // Adds or re-authenticates a Claude/Codex account on the Mac whose accounts.list the phone shows.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: HostAccountSignInStartParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['accounts.hostSignInStart']> => {
      const owner = signInOwner(ctx)
      const flows = hostSignInFlows(ctx.runtime)
      if (params.provider !== 'claude-kept') {
        return flows.start(owner, params.provider, params.accountId)
      }
      const host = await requireInstalledStructuredHost(ctx, params.sessionId, true)
      const item = await host.historyItem(params.sessionId, params.itemId)
      const accountId = await keptSignInAccount(host, params, item)
      if (!accountId) {
        throw new Error('This chat no longer has a saved account to sign in.')
      }
      return flows.start(owner, 'claude', accountId)
    }
  }),
  defineMethod({
    name: 'accounts.hostSignInWait',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: HostAccountSignInWaitParams,
    handler: async (
      { flowId, afterRevision },
      ctx
    ): Promise<RpcResultByMethod['accounts.hostSignInWait']> =>
      hostSignInFlows(ctx.runtime).wait(signInOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'accounts.hostSignInSubmitCode',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: HostAccountSignInCodeParams,
    handler: async (
      { flowId, code },
      ctx
    ): Promise<RpcResultByMethod['accounts.hostSignInSubmitCode']> =>
      hostSignInFlows(ctx.runtime).submitCode(signInOwner(ctx), flowId, code)
  }),
  defineMethod({
    name: 'accounts.hostSignInCancel',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: HostAccountSignInFlowParams,
    handler: async ({ flowId }, ctx): Promise<RpcResultByMethod['accounts.hostSignInCancel']> =>
      hostSignInFlows(ctx.runtime).cancel(signInOwner(ctx), flowId)
  }),
  ACCOUNT_SUBSCRIPTION_METHOD,
  defineMethod({
    name: 'accounts.unsubscribe',
    ...notShared('workspace'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: AccountsUnsubscribeParams,
    handler: async (params, { runtime }) => {
      runtime.parts.events.subscriptions.cleanup(params.subscriptionId)
      return { unsubscribed: true }
    }
  })
]

// The desktop's launch-env push and unsubscribes never touch the account services.
const ACCOUNT_SERVICE_FREE_METHODS: ReadonlySet<string> = new Set([
  'accounts.setHostLaunchEnv',
  'accounts.unsubscribe'
])

export const ACCOUNT_METHODS = ACCOUNT_METHOD_DEFINITIONS.map((method) =>
  ACCOUNT_SERVICE_FREE_METHODS.has(method.name)
    ? method
    : { ...method, requires: ['accounts'] satisfies OrcadFeature[] }
)
