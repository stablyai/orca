import { defineMethod, type RpcContext, notShared } from '../../core'
import { ACCOUNT_SUBSCRIPTION_METHOD } from './account-subscription-method'
import { ACCOUNT_RENAME_METHODS } from './account-rename-methods'
import { CLAUDE_RESET_GRANT_METHOD } from './claude-reset-grant-method'
import type { OrcadFeature } from '../../startup/orcad-readiness'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import { HostAccountSignInFlows } from '../../../agent-session/environment/host-account-sign-in-flows'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import {
  AddDataAccountParams,
  SelectDataAccountParams,
  RemoveDataAccountParams,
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
  SelectClaudeAccountParams,
  SelectCodexAccountForTargetParams,
  HostAccountSignInStartParams,
  HostAccountSignInWaitParams,
  HostAccountSignInFlowParams,
  HostAccountSignInCodeParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { HostAccountLaunchEnvParams } from '../../../../../shared/agent-launch/startup/host-account-launch-env'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'

// Why 10s: well under the CLI's 60s request timeout even when several Codex homes probe slowly.
const STALE_USAGE_WAIT_MS = 10_000
const CLI_FORCED_USAGE_WAIT_MS = 45_000

const hostSignIns = new WeakMap<OrcaRuntimeService, HostAccountSignInFlows>()
function hostSignInFlows(runtime: OrcaRuntimeService): HostAccountSignInFlows {
  let flows = hostSignIns.get(runtime)
  if (!flows) {
    flows = new HostAccountSignInFlows((provider, channel, accountId) =>
      runtime.runHostAccountSignIn(provider, channel, accountId)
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
  if (provider === 'claude' || provider === 'codex') {
    const state = await rateLimits.getState()
    await Promise.all(
      provider === 'claude'
        ? [
            rateLimits.refreshClaudeForTarget(state.claudeTarget, true),
            rateLimits.fetchInactiveClaudeAccountsOnOpen(false, true)
          ]
        : [
            rateLimits.refreshCodexForUser(state.codexTarget),
            rateLimits.fetchInactiveCodexAccountsOnOpen()
          ]
    )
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
  // Only the owning desktop pushes this host's account launch environment, including WSL.
  defineMethod({
    name: 'accounts.setHostLaunchEnv',
    ...notShared('accounts-admin'),
    params: HostAccountLaunchEnvParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind === 'mobile') {
        throw new Error('Only the Orca desktop that owns this host can set its accounts.')
      }
      runtime.setHostAccountLaunchEnv(params)
      return {}
    }
  }),
  // Local only: sign-in opens claude auth login on the execution host.
  defineMethod({
    name: 'accounts.beginClaudeSignIn',
    ...notShared('accounts-admin'),
    params: BeginClaudeSignInParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      return runtime.beginClaudeSignIn(params)
    }
  }),
  defineMethod({
    name: 'accounts.finishClaudeSignIn',
    ...notShared('accounts-admin'),
    params: FinishClaudeSignInParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      return runtime.finishClaudeSignIn(params)
    }
  }),
  defineMethod({
    name: 'accounts.cancelClaudeSignIn',
    ...notShared('accounts-admin'),
    params: FinishClaudeSignInParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Sign in on the Orca execution host.')
      }
      await runtime.cancelClaudeSignIn(params)
      return {}
    }
  }),
  defineMethod({
    name: 'accounts.listData',
    ...notShared('workspace'),
    params: null,
    handler: async (_, { runtime }) => runtime.getDataAccountsSnapshot()
  }),
  defineMethod({
    name: 'accounts.addDataFromHome',
    ...notShared('accounts-admin'),
    params: AddDataAccountParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Adding accounts is only available on the Orca host runtime.')
      }
      return runtime.addDataAccountFromHome(params.provider, params.sourceDataHome, params.label)
    }
  }),
  defineMethod({
    name: 'accounts.selectData',
    ...notShared('accounts-admin'),
    params: SelectDataAccountParams,
    handler: async (params, { runtime }) =>
      runtime.selectDataAccount(params.provider, params.accountId)
  }),
  defineMethod({
    name: 'accounts.removeData',
    ...notShared('accounts-admin'),
    params: RemoveDataAccountParams,
    handler: async (params, { runtime }) =>
      runtime.removeDataAccount(params.provider, params.accountId)
  }),
  defineMethod({
    name: 'accounts.list',
    ...notShared('workspace'),
    params: ListAccountsParams,
    handler: async (params, { runtime, caller }) => {
      // Refresh before replying: unfocused desktop polling and unopened account caches can leave mobile usage stale.
      if (params.refreshProvider) {
        await refreshExplicitProviderUsage(runtime.getUsageRateLimits(), params.refreshProvider)
      } else if (params.refreshUsage) {
        const refresh = runtime.refreshAccountsForMobile(params.displayedAccounts)
        if (caller?.kind === 'local-cli') {
          // Slow probes keep updating the cache after this call returns its snapshot.
          const failure = await withTimeout(
            refresh.catch((error: unknown) => ({ error })),
            CLI_FORCED_USAGE_WAIT_MS,
            undefined
          )
          if (failure) {
            throw failure.error
          }
        } else {
          await refresh
        }
      } else if (params.refreshStaleUsage) {
        // Slow inactive-account probes keep running; the caller gets what settled in time.
        await withTimeout(
          runtime.refreshAccountsForMobileSubscriber(),
          STALE_USAGE_WAIT_MS,
          undefined
        )
      }
      return runtime.getAccountsSnapshot()
    }
  }),
  defineMethod({
    name: 'accounts.selectClaude',
    ...notShared('accounts-admin'),
    params: SelectClaudeAccountParams,
    handler: async ({ accountId, ...options }, { runtime }) =>
      runtime.selectClaudeAccount(accountId, options)
  }),
  defineMethod({
    name: 'accounts.selectCodex',
    ...notShared('accounts-admin'),
    params: SelectAccountParams,
    handler: async (params, { runtime }) => runtime.selectCodexAccount(params.accountId)
  }),
  defineMethod({
    // Use a distinct RPC: old hosts strip unknown target fields and could otherwise clear the host slot.
    name: 'accounts.selectCodexForTarget',
    ...notShared('accounts-admin'),
    params: SelectCodexAccountForTargetParams,
    handler: async (params, { runtime }) =>
      runtime.selectCodexAccountForTarget(params.accountId, params.target)
  }),
  defineMethod({
    name: 'accounts.consumeCodexResetCredit',
    ...notShared('accounts-admin'),
    params: ConsumeCodexResetCreditParams,
    handler: async (params, { runtime }) =>
      runtime.consumeCodexRateLimitResetCredit(params.idempotencyKey, params.expectedScope)
  }),
  CLAUDE_RESET_GRANT_METHOD,
  defineMethod({
    name: 'accounts.removeClaude',
    ...notShared('accounts-admin'),
    params: RemoveAccountParams,
    handler: async (params, { runtime }) => runtime.removeClaudeAccount(params.accountId)
  }),
  defineMethod({
    name: 'accounts.removeCodex',
    ...notShared('accounts-admin'),
    params: RemoveAccountParams,
    handler: async (params, { runtime }) => runtime.removeCodexAccount(params.accountId)
  }),
  ...ACCOUNT_RENAME_METHODS,
  defineMethod({
    name: 'accounts.addClaudeFromConfigDir',
    ...notShared('accounts-admin'),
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
    params: AddCodexFromHomeParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Adding Codex accounts is only available on the Orca host runtime.')
      }
      return runtime.addCodexAccountFromHome(params.sourceHome, {
        runtime: params.runtime,
        wslDistro: params.wslDistro ?? null
      })
    }
  }),
  // Credentials stay on this host; the caller opens the page and relays its code (#20009).
  defineMethod({
    name: 'accounts.hostSignInStart',
    ...notShared('accounts-admin'),
    params: HostAccountSignInStartParams,
    handler: async ({ provider, accountId }, ctx) =>
      hostSignInFlows(ctx.runtime).start(signInOwner(ctx), provider, accountId)
  }),
  defineMethod({
    name: 'accounts.hostSignInWait',
    ...notShared('accounts-admin'),
    params: HostAccountSignInWaitParams,
    handler: async ({ flowId, afterRevision }, ctx) =>
      hostSignInFlows(ctx.runtime).wait(signInOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'accounts.hostSignInSubmitCode',
    ...notShared('accounts-admin'),
    params: HostAccountSignInCodeParams,
    handler: async ({ flowId, code }, ctx) =>
      hostSignInFlows(ctx.runtime).submitCode(signInOwner(ctx), flowId, code)
  }),
  defineMethod({
    name: 'accounts.hostSignInCancel',
    ...notShared('accounts-admin'),
    params: HostAccountSignInFlowParams,
    handler: async ({ flowId }, ctx) =>
      hostSignInFlows(ctx.runtime).cancel(signInOwner(ctx), flowId)
  }),
  ACCOUNT_SUBSCRIPTION_METHOD,
  defineMethod({
    name: 'accounts.unsubscribe',
    ...notShared('workspace'),
    params: AccountsUnsubscribeParams,
    handler: async (params, { runtime }) => {
      runtime.cleanupSubscription(params.subscriptionId)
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
