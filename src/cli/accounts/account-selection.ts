import { getRequiredStringFlagAllowingEmpty } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { getWslAccountTarget } from './account-wsl-location'
import {
  getManagedAccountLookupNames,
  isUnsupportedAccountRename,
  SYSTEM_DEFAULT_NAME_ID
} from '#shared/agent-accounts/managed-account-display-names'
import { formatAccountsBlock, formatDataAccounts } from './account-list-format'
import { antigravityAccounts } from './antigravity-account-commands'
import { assertDataAccountsSupported, listDataAccounts } from './data-account-commands'

const ACCOUNT_AGENTS = ['claude', 'codex', 'opencode', 'devin', 'antigravity'] as const
type AccountAgent = (typeof ACCOUNT_AGENTS)[number]

const AGENT_FLAG_HINT = 'Use --agent claude|codex|opencode|devin|antigravity.'
const ACCOUNT_FLAG_HINT = 'Use --account <id|email|label|system> from `orca account list`.'

/** A null id always means the host login, including when matched by name. */
type AccountChoice = { id: string | null; names: readonly (string | null | undefined)[] }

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
    choices: async () => getManagedAccountLookupNames((await read()).result.claude),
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
    choices: async () => getManagedAccountLookupNames((await read()).result.codex),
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
        .map((account) => account.id ?? 'system')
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
  if (accountId === null && query !== 'system' && getWslAccountTarget(ctx.cwd)) {
    throw new RuntimeClientError('invalid_argument', 'A host login name cannot select a WSL login.')
  }
  await provider.select(accountId)
}

/** `orca account rm`: forgets a saved account; the provider's own sign-in is never touched. */
export async function removeAgentAccount(ctx: HandlerContext): Promise<void> {
  const agent = readAgentFlag(ctx)
  const query = readAccountFlag(ctx)
  const provider = providerAccounts(ctx, agent)
  const accountId =
    query === 'system'
      ? null
      : resolveAccountId(provider.label, await provider.choices(), query, {
          allowSystem: provider.hasSystemDefault
        })
  if (accountId === null) {
    throw new RuntimeClientError(
      'invalid_argument',
      'System credentials are never removed; pass a saved account from `orca account list`.'
    )
  }
  await provider.remove(accountId)
}

/** Use a stable id for renames so a stale label cannot rename a different account. */
export async function renameAgentAccount(ctx: HandlerContext): Promise<void> {
  const agent = readAgentFlag(ctx)
  if (agent !== 'claude' && agent !== 'codex') {
    throw new RuntimeClientError('invalid_argument', 'Use --agent claude|codex for account rename.')
  }
  const accountId = readAccountFlag(ctx)
  const displayName = getRequiredStringFlagAllowingEmpty(ctx.flags, 'name')
  if (accountId === SYSTEM_DEFAULT_NAME_ID && getWslAccountTarget(ctx.cwd)) {
    throw new RuntimeClientError('invalid_argument', 'Rename the host login on the host itself.')
  }
  const label = agent === 'claude' ? 'Claude' : 'Codex'
  const response = await ctx.client
    .call<ClaudeRateLimitAccountsState | CodexRateLimitAccountsState>(
      agent === 'claude' ? 'accounts.renameClaude' : 'accounts.renameCodex',
      { accountId, displayName }
    )
    .catch((error: unknown) => {
      if (error instanceof RuntimeClientError && isUnsupportedAccountRename(error, accountId)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update Orca on the server to rename this account.'
        )
      }
      throw error
    })
  printResult(response, ctx.json, (state) => formatAccountsBlock(label, state))
}

/** `orca account list --agent <id>`: one provider's saved accounts. */
export async function listAgentAccounts(ctx: HandlerContext, agentFlag: unknown): Promise<void> {
  if (typeof agentFlag !== 'string' || !isAccountAgent(agentFlag)) {
    throw new RuntimeClientError('invalid_argument', AGENT_FLAG_HINT)
  }
  await providerAccounts(ctx, agentFlag).list()
}
