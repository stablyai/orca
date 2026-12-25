import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import type {
  LimitedAgentSwitch,
  SwitchProvider
} from '../../shared/agent-accounts/usage-limited-switch'
import { getWslAccountTarget } from './account-wsl-location'
import { getManagedAccountLookupNames } from '../../shared/agent-accounts/managed-account-display-names'
import { formatAccountsBlock, formatDataAccounts } from './account-list-format'
import { antigravityAccounts } from './antigravity-account-commands'
import { assertDataAccountsSupported, listDataAccounts } from './data-account-commands'

const ACCOUNT_AGENTS = ['claude', 'codex', 'opencode', 'devin', 'antigravity'] as const
type AccountAgent = (typeof ACCOUNT_AGENTS)[number]
const isContinueProvider = (agent: AccountAgent): agent is SwitchProvider =>
  agent === 'claude' || agent === 'codex' || agent === 'antigravity'

const AGENT_FLAG_HINT = 'Use --agent claude|codex|opencode|devin|antigravity.'
const ACCOUNT_FLAG_HINT = 'Use --account <id|email|label|system> from `orca account list`.'

/** One saved account and the names `--account` may call it by (email, label, subject). */
type AccountChoice = { id: string; names: readonly (string | null | undefined)[] }

/**
 * Every provider with saved accounts, behind one shape so select and rm resolve
 * `--account` the same way. Each operation prints its own result, which keeps the
 * per-provider state types out of the shared code.
 */
type ProviderAccounts = {
  label: string
  /** Whether `system` (the provider's own sign-in, outside Orca's vault) can be selected. */
  hasSystemDefault: boolean
  choices: () => Promise<AccountChoice[]>
  list: () => Promise<void>
  select: (accountId: string | null) => Promise<void>
  remove: (accountId: string) => Promise<void>
}

type ClaudeCodexSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
}

function claudeAccounts({ client, json }: HandlerContext): ProviderAccounts {
  const read = () => client.call<ClaudeCodexSnapshot>('accounts.list', { refreshUsage: false })
  const print = async (method: string, accountId: string | null) =>
    printResult(
      await client.call<ClaudeRateLimitAccountsState>(method, { accountId }),
      json,
      (state) => formatAccountsBlock('Claude', state)
    )
  return {
    label: 'Claude',
    hasSystemDefault: true,
    choices: async () => getManagedAccountLookupNames((await read()).result.claude.accounts),
    list: async () => {
      const response = await read()
      printResult({ ...response, result: response.result.claude }, json, (state) =>
        formatAccountsBlock('Claude', state)
      )
    },
    select: (accountId) => print('accounts.selectClaude', accountId),
    remove: (accountId) => print('accounts.removeClaude', accountId)
  }
}

function codexAccounts({ client, cwd, json }: HandlerContext): ProviderAccounts {
  const read = () => client.call<ClaudeCodexSnapshot>('accounts.list', { refreshUsage: false })
  const format = (state: CodexRateLimitAccountsState) => formatAccountsBlock('Codex', state)
  const wslTarget = getWslAccountTarget(cwd)
  return {
    label: 'Codex',
    hasSystemDefault: true,
    choices: async () => getManagedAccountLookupNames((await read()).result.codex.accounts),
    list: async () => {
      const response = await read()
      printResult({ ...response, result: response.result.codex }, json, format)
    },
    // Why ForTarget from WSL: plain selectCodex always writes the Windows host slot.
    select: async (accountId) =>
      printResult(
        wslTarget
          ? await client.call<CodexRateLimitAccountsState>('accounts.selectCodexForTarget', {
              accountId,
              target: wslTarget
            })
          : await client.call<CodexRateLimitAccountsState>('accounts.selectCodex', { accountId }),
        json,
        format
      ),
    remove: async (accountId) =>
      printResult(
        await client.call<CodexRateLimitAccountsState>('accounts.removeCodex', { accountId }),
        json,
        format
      )
  }
}

function dataAccounts(ctx: HandlerContext, provider: ManagedDataAccountProvider): ProviderAccounts {
  const { client, json } = ctx
  const label = provider === 'opencode' ? 'OpenCode' : 'Devin'
  const read = async () => {
    await assertDataAccountsSupported(ctx)
    const response =
      await client.call<Partial<Record<ManagedDataAccountProvider, ManagedDataAccountsState>>>(
        'accounts.listData'
      )
    const state = response.result[provider]
    if (!state) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Managed accounts are unavailable on this host.'
      )
    }
    return { ...response, result: state }
  }
  const print = async (method: string, accountId: string | null) =>
    printResult(
      await client.call<ManagedDataAccountsState>(method, { provider, accountId }),
      json,
      (state) => formatDataAccounts(label, state)
    )
  return {
    label,
    hasSystemDefault: true,
    choices: async () =>
      (await read()).result.accounts.map((account) => ({ id: account.id, names: [account.label] })),
    list: () => listDataAccounts(ctx, provider),
    select: (accountId) => print('accounts.selectData', accountId),
    remove: (accountId) => print('accounts.removeData', accountId)
  }
}

function providerAccounts(ctx: HandlerContext, agent: AccountAgent): ProviderAccounts {
  switch (agent) {
    case 'claude':
      return claudeAccounts(ctx)
    case 'codex':
      return codexAccounts(ctx)
    case 'opencode':
    case 'devin':
      return dataAccounts(ctx, agent)
    case 'antigravity':
      return antigravityAccounts(ctx)
  }
}

function isAccountAgent(value: string): value is AccountAgent {
  return ACCOUNT_AGENTS.some((agent) => agent === value)
}

// Why required: switching or removing an account decides which subscription is billed,
// so the provider is never guessed.
function readAgentFlag(ctx: HandlerContext): AccountAgent {
  const agent = ctx.flags.get('agent')
  if (typeof agent !== 'string') {
    throw new RuntimeClientError('invalid_argument', AGENT_FLAG_HINT)
  }
  if (!isAccountAgent(agent)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Unsupported --agent "${agent}". ${AGENT_FLAG_HINT}`
    )
  }
  return agent
}

function readAccountFlag(ctx: HandlerContext): string {
  const account = ctx.flags.get('account')
  if (typeof account !== 'string' || !account.trim()) {
    throw new RuntimeClientError('invalid_argument', ACCOUNT_FLAG_HINT)
  }
  return account.trim()
}

function wantsContinue(ctx: HandlerContext): boolean {
  return ctx.flags.get('continue') === true
}

/** Ask the host to resume open sessions it paused at a usage limit on `accountId`. */
async function continueLimitedAgents(
  ctx: HandlerContext,
  provider: SwitchProvider,
  accountId: string | null
): Promise<void> {
  let listed: RuntimeRpcSuccess<LimitedAgentSwitch>
  try {
    listed = await ctx.client.call<LimitedAgentSwitch>('accounts.usageLimitedAgents', {
      provider,
      accountId
    })
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      (error.code === 'method_not_found' || error.code === 'method_not_supported')
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update or restart this Orca host to continue usage-limited agents from the CLI.'
      )
    }
    throw error
  }
  const cutIds = listed.result.agents.filter((agent) => agent.eligible).map((agent) => agent.cutId)
  if (listed.result.action !== 'offer' || cutIds.length === 0) {
    return
  }
  await ctx.client.call<LimitedAgentSwitch>('accounts.continueLimitedAgents', {
    provider,
    accountId,
    switchedAt: listed.result.switchedAt,
    cutIds
  })
  if (!ctx.json) {
    console.log(
      cutIds.length === 1
        ? 'Asked Orca to continue 1 usage-limited agent on the selected account.'
        : `Asked Orca to continue ${cutIds.length} usage-limited agents on the selected account.`
    )
  }
}

/**
 * Resolves `--account` to a saved account id: an exact id first, then a
 * case-insensitive email, label or subject. `system` is the provider's own sign-in
 * (null). A name shared by several accounts — one email in two organizations — is
 * refused with their ids rather than guessing which subscription to bill.
 */
function resolveAccountId(
  label: string,
  accounts: readonly AccountChoice[],
  query: string,
  { allowSystem }: { allowSystem: boolean }
): string | null {
  if (query === 'system') {
    if (!allowSystem) {
      throw new RuntimeClientError('invalid_argument', `${label} has no system default.`)
    }
    return null
  }
  return resolveSavedAccountId(label, accounts, query)
}

function resolveSavedAccountId(
  label: string,
  accounts: readonly AccountChoice[],
  query: string
): string {
  const byId = accounts.find((account) => account.id === query)
  if (byId) {
    return byId.id
  }
  const needle = query.toLowerCase()
  const byName = accounts.filter((account) =>
    account.names.some((name) => name?.toLowerCase() === needle)
  )
  if (byName.length === 1) {
    return byName[0].id
  }
  if (byName.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Several ${label} accounts match "${query}"; pass one of their ids: ${byName
        .map((account) => account.id)
        .join(', ')}.`
    )
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `No managed ${label} account matches "${query}". Run \`orca account list\` to see the saved accounts.`
  )
}

/** `orca account select`: the account new launches of that agent use on this host. */
export async function selectAgentAccount(ctx: HandlerContext): Promise<void> {
  const agent = readAgentFlag(ctx)
  const query = readAccountFlag(ctx)
  const continueAfterSelect = wantsContinue(ctx)
  if (continueAfterSelect && !isContinueProvider(agent)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--continue is available for --agent claude, codex or antigravity, not ${agent}.`
    )
  }
  // Why: accounts.selectClaude carries no target, so `system` from the WSL bridge
  // would reset the Windows host's selection instead of the distro's.
  if (agent === 'claude' && query === 'system' && getWslAccountTarget(ctx.cwd)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Select the Claude system default for a WSL distro in Orca Settings > AI Provider Accounts.'
    )
  }
  const provider = providerAccounts(ctx, agent)
  const accountId = resolveAccountId(provider.label, await provider.choices(), query, {
    allowSystem: provider.hasSystemDefault
  })
  await provider.select(accountId)
  if (continueAfterSelect && isContinueProvider(agent)) {
    await continueLimitedAgents(ctx, agent, accountId)
  }
}

/** `orca account rm`: forgets a saved account; the provider's own sign-in is never touched. */
export async function removeAgentAccount(ctx: HandlerContext): Promise<void> {
  const agent = readAgentFlag(ctx)
  const query = readAccountFlag(ctx)
  if (query === 'system') {
    throw new RuntimeClientError(
      'invalid_argument',
      'System credentials are never removed; pass a saved account from `orca account list`.'
    )
  }
  const provider = providerAccounts(ctx, agent)
  await provider.remove(resolveSavedAccountId(provider.label, await provider.choices(), query))
}

/** `orca account list --agent <id>`: one provider's saved accounts. */
export async function listAgentAccounts(ctx: HandlerContext, agentFlag: unknown): Promise<void> {
  if (typeof agentFlag !== 'string' || !isAccountAgent(agentFlag)) {
    throw new RuntimeClientError('invalid_argument', AGENT_FLAG_HINT)
  }
  await providerAccounts(ctx, agentFlag).list()
}
