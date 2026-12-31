import type { ClaudeConfigFolderProblem } from './claude/claude-config-dirs'
import type { CodexAccountSelectionTarget } from './codex/codex-selection-lane'
import type { ClaudeAccountSwitchRunningSessions } from './claude/claude-account-switch-settings'
import { isPlainRecord } from '../validation/plain-record'

export type HostAccountPickCause = 'person' | 'automatic'

export type HostAccountPick = {
  id: string | null
  by: HostAccountPickCause
  keep?: true
}

/** Valid persisted pick marker for `selectedHostId`; malformed or mismatched values count as none. */
export function normalizeHostAccountPick(
  raw: unknown,
  selectedHostId: string | null
): HostAccountPick | undefined {
  if (!isPlainRecord(raw)) {
    return undefined
  }
  const { id, by, keep } = raw
  if (by !== 'person' && by !== 'automatic') {
    return undefined
  }
  if (id !== null && (typeof id !== 'string' || id.trim().length === 0)) {
    return undefined
  }
  if (keep !== undefined && keep !== true) {
    return undefined
  }
  if (id !== selectedHostId) {
    return undefined
  }
  return keep === true ? { id, by, keep: true } : { id, by }
}

export function withMatchingHostPick(
  host: string | null,
  wsl: Record<string, string | null>,
  hostPick: unknown
): { host: string | null; wsl: Record<string, string | null>; hostPick?: HostAccountPick } {
  const normalizedPick = normalizeHostAccountPick(hostPick, host)
  return normalizedPick ? { host, wsl, hostPick: normalizedPick } : { host, wsl }
}

export type ManagedDataAccountProvider = 'opencode' | 'devin' | 'muse'

export type ManagedDataAccountSummary = {
  id: string
  label: string
  integrations: string[]
  createdAt: number
  /** Set when Orca saw a sign-in fail on this profile; cleared when it signs in again. */
  signedOutAt?: number
}

export type ManagedDataAccountsState = {
  accounts: ManagedDataAccountSummary[]
  activeAccountId: string | null
}

export type CodexManagedAccount = {
  id: string
  email: string
  managedHomePath: string
  managedHomeRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxHomePath?: string | null
  chatgptUser?: {
    id: string
    email: string
    providerAccountId?: string | null
    workspaceAccountId?: string | null
    lastAuthenticatedAt: number
  }
  providerAccountId?: string | null
  workspaceLabel?: string | null
  workspaceAccountId?: string | null
  createdAt: number
  updatedAt: number
  lastAuthenticatedAt: number
  signedOutAt?: number
}

export type CodexManagedAccountSummary = {
  id: string
  email: string
  /** The name the user gave this account; the email stays its sign-in identity. */
  displayName?: string
  managedHomeRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  providerAccountId?: string | null
  workspaceLabel?: string | null
  workspaceAccountId?: string | null
  createdAt: number
  updatedAt: number
  lastAuthenticatedAt: number
}

/** Read-only identity of real ~/.codex for system-default (activeAccountId:null) display/attribution; this path never writes it. */
export type CodexSystemDefaultIdentity = {
  /** True when ~/.codex/auth.json exists (signed in via a token file). */
  hasAuth: boolean
  /** 'oauth' = ChatGPT sign-in with an id token (has ChatGPT usage);
   *  'api-key' = env-key/custom provider (no ChatGPT usage);
   *  'none' = signed out; older hosts also send it for a login they could not read. */
  authKind: 'oauth' | 'api-key' | 'none'
  email: string | null
  providerAccountId: string | null
  workspaceLabel: string | null
}

export type CodexRateLimitAccountsState = {
  accounts: CodexManagedAccountSummary[]
  activeAccountId: string | null
  activeAccountIdsByRuntime?: CodexManagedAccountRuntimeSelection
  /** Host’s real ~/.codex identity; omitted where unresolved, such as per-distro WSL. */
  systemDefault?: CodexSystemDefaultIdentity
}

export type CodexManagedAccountRuntimeSelection = {
  host: string | null
  wsl: Record<string, string | null>
  hostPick?: HostAccountPick
}

export type ClaudeManagedAccount = {
  id: string
  email: string
  managedAuthPath: string
  managedAuthRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  wslLinuxAuthPath?: string | null
  authMethod: 'subscription-oauth' | 'unknown'
  organizationUuid?: string | null
  organizationName?: string | null
  /** Who Claude says this login is. Main process only: never part of a summary or window settings. */
  claudeUser?: { id: string; organizationUuid: string }
  createdAt: number
  updatedAt: number
  lastAuthenticatedAt: number
  signedOutAt?: number
}

export type ClaudeMismatchedFolderLogin = {
  email: string
  organizationUuid: string | null
  organizationName: string | null
}

export type ClaudeManagedAccountSummary = {
  id: string
  email: string
  /** The name the user gave this account; the email stays its sign-in identity. */
  displayName?: string
  managedAuthRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
  authMethod: 'subscription-oauth' | 'unknown'
  organizationUuid?: string | null
  organizationName?: string | null
  createdAt: number
  updatedAt: number
  lastAuthenticatedAt: number
  /** Its folder holds no login yet, e.g. an account saved by an older Orca; it needs a sign-in. */
  needsSignIn?: true
  /** Its folder holds a login for another identity; the saved account stays untouched until re-signed in. */
  mismatchedLogin?: ClaudeMismatchedFolderLogin
  /** Its folder holds no login, so its launches run on System default, signed in to it. */
  runsOnSystemDefault?: true
  /** The host folder its launches use; a legacy account's saved path may name an older one. */
  home?: string
  /** Host accounts: the folder it shares skills, agents, hooks, plugins, CLAUDE.md and settings from, as `~/…` under home. */
  configDir?: string
  /** The user chose `configDir`; absent means the default. */
  configDirChosen?: true
  /** The chosen `configDir` can't be used, so launches on this account are refused. */
  configDirProblem?: ClaudeConfigFolderProblem
}

/** A sign-in to a new account folder, or to a saved account's own when `accountId` is given. */
export type ClaudeSignInRequest = {
  accountId?: string
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

/** A sign-in in progress: `configDir` is the CLAUDE_CONFIG_DIR `claude auth login` runs against. */
export type ClaudeAccountSignIn = {
  accountId: string
  configDir: string
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export type ClaudeSystemDefaultSignInIssue = 'missing' | 'expired'

export type ClaudeRateLimitAccountsState = {
  accounts: ClaudeManagedAccountSummary[]
  activeAccountId: string | null
  activeAccountIdsByRuntime?: ClaudeManagedAccountRuntimeSelection
  /** The login System default holds, when the host can read it. */
  systemDefaultEmail?: string
  systemDefaultOrganizationUuid?: string
  /** The host folder System default launches use, when accounts exist. */
  systemDefaultHome?: string
  /** The folder System default launches read, login included, as `~/…` under home; set on the host. */
  systemDefaultConfigDir?: string
  systemDefaultConfigDirChosen?: true
  /** The chosen System default folder can't be used, so its launches are refused. */
  systemDefaultConfigDirProblem?: ClaudeConfigFolderProblem
  /** An older Orca's copy-based switching once wrote an account's login into System default. */
  systemDefaultMayBeCopied?: boolean
  /** The host's System default Claude login is missing, expired, or refused as signed out. */
  systemDefaultNeedsSignIn?: ClaudeSystemDefaultSignInIssue
}

/** A Claude switch made over runtime RPC, e.g. from the phone. */
export type ClaudeAccountSelectionChange = {
  target: CodexAccountSelectionTarget
  before: { state: ClaudeRateLimitAccountsState; accountId: string | null }
  after: { state: ClaudeRateLimitAccountsState; accountId: string | null }
  /** Terminals whose prompt held unsent text at the switch, or could not be read; the window leaves them running. */
  unsentPtyIds?: readonly string[]
  /** When main started reading those prompts; the window holds a terminal typed in since. */
  promptsReadAt?: number
  /** The switching client's own choice for running sessions; absent, the host's setting decides. */
  runningSessions?: ClaudeAccountSwitchRunningSessions
  /** Nothing was selected: this answers the Ask a switch to this account left open. */
  answersAskFor?: string | null
  /** Opaque token from the Ask summary being answered so an older toast cannot answer a later switch. */
  answersAskId?: string
}

/** What a server did with its running Claude terminals when its account switched. */
export type ClaudeHostRunningSessionsMove = {
  /** Restarting on the new account, each resuming its conversation. */
  restarting: number
  /** Running Claude terminals that may still be on the previous account. */
  notMoved: number
  /** Of `notMoved`, those the server restarts when the same switch is sent again with `restart`. */
  canRestart?: number
  /** Identifies this Ask so only a reply to this exact toast can restart the sessions it counted. */
  askId?: string
  /** Of `restarting`, those starting a new conversation because the server doesn't know theirs. */
  fresh?: number
}

/** `runningSessions` is absent from older servers, and from hosts whose window moves its own. */
export type ClaudeAccountSelectResult = ClaudeRateLimitAccountsState & {
  runningSessions?: ClaudeHostRunningSessionsMove
}

/** Moves a host's running Claude sessions after a switch; a host without a window reports them. */
export type ClaudeAccountSelectedHandler = (
  change: ClaudeAccountSelectionChange
) => Promise<ClaudeHostRunningSessionsMove | undefined>

export type ClaudeManagedAccountRuntimeSelection = {
  host: string | null
  wsl: Record<string, string | null>
  hostPick?: HostAccountPick
}
