import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { ExplicitUsageRefreshProvider } from '../../shared/rpc-contract/accounts/accounts-params'
import { formatAccountUsage } from './account-usage-format'
import {
  ACCOUNT_USAGE_AGENTS,
  type AccountUsageAgent,
  type AccountsUsageSnapshot,
  buildAccountUsageRows
} from './account-usage-rows'

// Agents the host can refresh on their own; a refresh of any other agent re-reads every provider.
const SINGLE_PROVIDER_REFRESH: readonly ExplicitUsageRefreshProvider[] = [
  'grok',
  'cursor',
  'opencode-go',
  'zcode'
]

function isAccountUsageAgent(value: unknown): value is AccountUsageAgent {
  return ACCOUNT_USAGE_AGENTS.some((known) => known === value)
}

function isSingleProviderRefresh(
  agent: AccountUsageAgent | undefined
): agent is ExplicitUsageRefreshProvider {
  return SINGLE_PROVIDER_REFRESH.some((provider) => provider === agent)
}

/**
 * Params for `accounts.list`. Without --fresh the host only returns its roster and in-memory usage:
 * no provider request and no UI update, so scripts can poll it. With --fresh, a current host
 * refreshes only an --agent it can refresh alone; an older host ignores `refreshProvider` and
 * falls back to the full `refreshUsage` read.
 */
function accountUsageListParams(
  agent: AccountUsageAgent | undefined,
  fresh: boolean
): Record<string, unknown> {
  if (!fresh) {
    return { refreshUsage: false }
  }
  return isSingleProviderRefresh(agent)
    ? { refreshUsage: true, refreshProvider: agent }
    : { refreshUsage: true }
}

/** Prints per-account rate-limit usage from the host's accounts snapshot. */
export async function showAccountUsage({ client, flags, json }: HandlerContext): Promise<void> {
  const agentFlag = flags.get('agent')
  if (agentFlag !== undefined && !isAccountUsageAgent(agentFlag)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unsupported --agent "${String(agentFlag)}". Use one of: ${ACCOUNT_USAGE_AGENTS.join(', ')}.`
    )
  }
  const agent = agentFlag
  const fresh = flags.get('fresh') === true
  const response = await client.call<Partial<AccountsUsageSnapshot>>(
    'accounts.list',
    accountUsageListParams(agent, fresh),
    { timeoutMs: 120_000 }
  )
  const { claude, codex, rateLimits } = response.result
  if (!claude || !codex || !rateLimits) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The running Orca runtime does not report account usage. Update or restart Orca and try again.'
    )
  }
  const accounts = buildAccountUsageRows({ claude, codex, rateLimits }, { fresh }).filter(
    (row) => agent === undefined || row.agent === agent
  )
  printResult({ ...response, result: { accounts } }, json, (result) =>
    formatAccountUsage(result.accounts, Date.now())
  )
}
