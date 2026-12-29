// Every provider whose accounts Orca saves, and whether one session can run on a named one of them.
// The only place that knows: whatever lets a person pick an account for part of their work reads this.
import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import type { ManagedDataAccountProvider } from '#shared/agent-accounts/managed-account-types'
import {
  getClaudeOrganizationLabel,
  getManagedAccountDisplayName,
  type ManagedAccountNameProvider
} from '#shared/agent-accounts/managed-account-display-names'
import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { claudeSavedAccountHome } from '../claude/structured/launch/claude-launch-account'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { codexSavedAccountHome } from '../codex-accounts/runtime-home/routing/named-codex-launch-home'
import { CODEX_STRUCTURED_AGENT } from '../codex/structured/launch/codex-structured-agent-definition'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import { MUSE_MSP_AGENT } from '../muse/muse-msp-agent-definition'

/** Widening any of these unions makes the compiler ask for the provider's entry below. */
export type SavedAccountProvider =
  | AutomaticAccountSwitchProvider
  | ManagedDataAccountProvider
  | OrderedAccountProvider
  | ManagedAccountNameProvider

export type SavedAccount = {
  id: string
  label: string
  /** What a person may call it by, besides its id. */
  names: readonly string[]
  /** Set when no session can start on it now. */
  unavailable?: 'signed-out' | 'other-system'
}

export type SavedAccountHost = {
  settings: () => Partial<
    Pick<
      GlobalSettings,
      'claudeManagedAccounts' | 'codexManagedAccounts' | 'managedAccountDisplayNames'
    >
  >
  launchEnv: (agent: StructuredAgentId) => Record<string, string>
}

export type SavedAccountSessions = {
  accounts: (host: SavedAccountHost) => readonly SavedAccount[]
  /** Whether an open chat moves to another account when its agent next starts, or keeps the one it
   *  was created on. A `next-start` agent's adapter takes the launch's `targetAccount`. */
  moves: 'next-start' | 'never'
  /** The account home a session started on the account runs in; throws when it can't start there. */
  home: (accountId: string, host: SavedAccountHost) => Promise<AgentSessionAccountHome>
}

export type SavedAccountProviderEntry = {
  label: string
  agents: readonly StructuredAgentId[]
  /** `one-at-a-time`: every session on the computer shares one signed-in account. */
  sessions: SavedAccountSessions | 'one-at-a-time'
}

export type SavedAccountProviders = Readonly<Record<string, SavedAccountProviderEntry>>

type EmailAccount = {
  id: string
  email: string
  signedOutAt?: number
  wslDistro?: string | null
}

function emailAccount(
  provider: ManagedAccountNameProvider,
  account: EmailAccount,
  { runtime, detail }: { runtime: 'host' | 'wsl' | undefined; detail: string | null | undefined },
  host: SavedAccountHost
): SavedAccount {
  const name = getManagedAccountDisplayName(
    host.settings().managedAccountDisplayNames,
    provider,
    account.id
  )
  const unavailable =
    runtime === 'wsl' || account.wslDistro
      ? 'other-system'
      : account.signedOutAt !== undefined
        ? 'signed-out'
        : undefined
  return {
    id: account.id,
    label: [name ?? account.email, ...(detail ? [`(${detail})`] : [])].join(' '),
    names: [account.email, ...(name ? [name] : [])],
    ...(unavailable ? { unavailable } : {})
  }
}

function dataAccounts(
  provider: ManagedDataAccountProvider,
  home: (id: string, environment: Record<string, string>) => AgentSessionAccountHome
): SavedAccountSessions {
  return {
    moves: 'never',
    accounts: () =>
      getManagedDataAccountService()
        .list(provider)
        .accounts.map(({ id, label, signedOutAt }) => ({
          id,
          label,
          names: [label],
          ...(signedOutAt === undefined ? {} : { unavailable: 'signed-out' as const })
        })),
    // Reading the environment also proves the profile folder is there and Orca's.
    home: async (id) => home(id, getManagedDataAccountService().environmentForAccount(provider, id))
  }
}

export const SAVED_ACCOUNT_PROVIDERS: Readonly<
  Record<SavedAccountProvider, SavedAccountProviderEntry>
> = {
  claude: {
    label: 'Claude',
    agents: ['claude'],
    sessions: {
      moves: 'next-start',
      accounts: (host) =>
        (host.settings().claudeManagedAccounts ?? []).map((account) =>
          emailAccount(
            'claude',
            account,
            { runtime: account.managedAuthRuntime, detail: getClaudeOrganizationLabel(account) },
            host
          )
        ),
      home: async (id, host) =>
        agentSessionAccountHome(
          CLAUDE_STRUCTURED_AGENT,
          await claudeSavedAccountHome(id, host.launchEnv('claude'))
        )
    }
  },
  codex: {
    label: 'Codex',
    agents: ['codex'],
    sessions: {
      moves: 'next-start',
      accounts: (host) =>
        (host.settings().codexManagedAccounts ?? []).map((account) =>
          emailAccount(
            'codex',
            account,
            { runtime: account.managedHomeRuntime, detail: account.workspaceLabel },
            host
          )
        ),
      home: async (id, host) =>
        agentSessionAccountHome(
          CODEX_STRUCTURED_AGENT,
          await codexSavedAccountHome(host.settings().codexManagedAccounts ?? [], id)
        )
    }
  },
  antigravity: { label: 'Antigravity', agents: ['antigravity'], sessions: 'one-at-a-time' },
  opencode: {
    label: 'OpenCode',
    agents: ['opencode', 'opencode2'],
    sessions: dataAccounts('opencode', (managedProfileId) => ({
      kind: 'opencode',
      locator: { kind: 'managed', managedProfileId }
    }))
  },
  devin: {
    label: 'Devin',
    agents: ['devin'],
    sessions: dataAccounts('devin', (_id, { XDG_DATA_HOME }) => ({
      variable: process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME',
      path: XDG_DATA_HOME
    }))
  },
  muse: {
    label: 'Muse',
    agents: ['muse'],
    sessions: dataAccounts('muse', (_id, { XDG_DATA_HOME }) =>
      agentSessionAccountHome(MUSE_MSP_AGENT, XDG_DATA_HOME)
    )
  }
}

/** The provider whose accounts `agent` runs on; null for an agent with no saved accounts. */
export function savedAccountProviderOfAgent(
  agent: string,
  providers: SavedAccountProviders = SAVED_ACCOUNT_PROVIDERS
): { key: string; entry: SavedAccountProviderEntry } | null {
  const found = Object.entries(providers).find(([, entry]) => entry.agents.includes(agent))
  return found ? { key: found[0], entry: found[1] } : null
}
