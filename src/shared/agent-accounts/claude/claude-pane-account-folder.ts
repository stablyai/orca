import type {
  ClaudeAccountSelectionChange,
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../managed-account-types'
import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'

/** Slash-fold only Windows drive/UNC folders, so a POSIX Claude config folder keeps its literal backslash. */
export function claudeConfigFolderKey(path: string): string {
  const separated = isWindowsAbsolutePathLike(path) ? path.replace(/\\/g, '/') : path
  return separated.replace(/\/+$/, '')
}

/** Fold separators and case by the path's owner: Windows drive/UNC folders, never POSIX or WSL Linux folders. */
function normalizeFolder(path: string, platform: NodeJS.Platform): string {
  const normalized = claudeConfigFolderKey(path)
  return platform === 'win32' && isCaseInsensitiveRuntimeRoot(path)
    ? normalized.toLowerCase()
    : normalized
}

/** Resolve the account actually used at launch; an account without its own login may use System default (null). */
export function claudeLaunchAccountId(
  state: Pick<ClaudeRateLimitAccountsState, 'accounts'>,
  accountId: string | null
): string | null {
  const account = state.accounts.find((candidate) => candidate.id === accountId)
  return account?.runsOnSystemDefault ? null : accountId
}

/** The host's Claude folders and logins as main read them at the switch; WSL guests' are never read. */
export type ClaudeHostFolders = Pick<
  ClaudeRateLimitAccountsState,
  'accounts' | 'systemDefaultHome' | 'systemDefaultEmail' | 'systemDefaultOrganizationUuid'
>

/** A Claude selection as a host's mover reads it: only the host's folders and logins on each side. */
export type ClaudeHostSelectionChange = Omit<ClaudeAccountSelectionChange, 'before' | 'after'> & {
  before: { state: ClaudeHostFolders; accountId: string | null }
  after: { state: ClaudeHostFolders; accountId: string | null }
}

/** Where a pane's Claude keeps its config, read from its transcript path. */
export type ClaudePaneFolder =
  | { kind: 'account'; accountId: string }
  | { kind: 'system-default' }
  | { kind: 'own-folder' }

/** The config folder a Claude transcript sits in, as spelled in its path. */
export function claudeTranscriptConfigDir(transcriptPath: string | undefined): string | undefined {
  const projectsIndex = transcriptPath?.replace(/\\/g, '/').lastIndexOf('/projects/') ?? -1
  return projectsIndex > 0 ? transcriptPath?.slice(0, projectsIndex) : undefined
}

/** The same transcript as another Claude config folder holds it, or undefined when the path
 *  names no config folder. Its project folder comes from the cwd, which a resume keeps. */
export function claudeTranscriptPathIn(
  transcriptPath: string | undefined,
  configDir: string
): string | undefined {
  const transcriptConfigDir = claudeTranscriptConfigDir(transcriptPath)
  // A POSIX folder name may end in a literal backslash; only a Windows folder ends in a separator.
  const folder = configDir.replace(isWindowsAbsolutePathLike(configDir) ? /[\\/]+$/ : /\/+$/, '')
  return transcriptPath && transcriptConfigDir
    ? folder + transcriptPath.slice(transcriptConfigDir.length)
    : undefined
}

/** Undefined means no hook evidence; without the host's default home every unmanaged folder is System default.
 *  `platform` is the machine whose paths these are. */
export function resolveClaudePaneFolder(
  transcriptPath: string | undefined,
  saved: readonly ClaudeManagedAccount[],
  host: ClaudeHostFolders | undefined,
  platform: NodeJS.Platform
): ClaudePaneFolder | undefined {
  const transcriptConfigDir = claudeTranscriptConfigDir(transcriptPath)
  if (!transcriptConfigDir) {
    return undefined
  }
  const configDir = normalizeFolder(transcriptConfigDir, platform)
  const isConfigDir = (folder: string | null | undefined): boolean =>
    !!folder && normalizeFolder(folder, platform) === configDir
  const account =
    saved.find((candidate) =>
      [candidate.managedAuthPath, candidate.wslLinuxAuthPath].some(isConfigDir)
    ) ?? host?.accounts.find((candidate) => isConfigDir(candidate.home))
  if (account) {
    return { kind: 'account', accountId: account.id }
  }
  return !host?.systemDefaultHome || isConfigDir(host.systemDefaultHome)
    ? { kind: 'system-default' }
    : { kind: 'own-folder' }
}

/**
 * Whether a pane runs on an account (null is System default). A System default pane also counts
 * when that folder is signed in to the account's own login, as an older Orca's copied login is.
 * Managed folders are never compared by login: two saved accounts may share one on purpose.
 */
export function isClaudePaneOnAccount(
  folder: ClaudePaneFolder | undefined,
  accountId: string | null,
  host?: ClaudeHostFolders
): boolean {
  if (folder?.kind === 'account') {
    return folder.accountId === accountId
  }
  if (folder?.kind !== 'system-default') {
    return false
  }
  if (accountId === null) {
    return true
  }
  const account = host?.accounts.find((candidate) => candidate.id === accountId)
  // Why strict: a missing organization never matches, since one email can hold personal and team logins.
  return (
    !!host?.systemDefaultEmail &&
    !!host.systemDefaultOrganizationUuid &&
    !!account &&
    // Why: only a signed-in folder's summary carries that folder's login rather than the saved one.
    !account.needsSignIn &&
    !account.runsOnSystemDefault &&
    account.organizationUuid === host.systemDefaultOrganizationUuid &&
    account.email.trim().toLowerCase() === host.systemDefaultEmail.trim().toLowerCase()
  )
}

/** Whether a move from `folder` to `toAccountId` (null: System default) crosses organizations.
 *  Claude refuses to resume a conversation under another organization ("This session belongs to
 *  another account"); an unknown organization on either side never blocks. An account that runs
 *  on System default lands under System default's organization. A folder no hook has named yet
 *  may be in any organization here, so it blocks whenever another known one exists. */
export function claudeMoveCrossesOrganization(
  folder: ClaudePaneFolder | undefined,
  toAccountId: string | null,
  host: ClaudeHostFolders
): boolean {
  const organizationOf = (accountId: string | null): string | null | undefined =>
    accountId === null
      ? host.systemDefaultOrganizationUuid
      : host.accounts.find((account) => account.id === accountId)?.organizationUuid
  const to = organizationOf(claudeLaunchAccountId(host, toAccountId))
  if (!to) {
    return false
  }
  if (!folder) {
    return [null, ...host.accounts.map((account) => account.id)].some((accountId) => {
      const organization = organizationOf(claudeLaunchAccountId(host, accountId))
      return !!organization && organization !== to
    })
  }
  const from =
    folder.kind === 'account'
      ? organizationOf(folder.accountId)
      : folder.kind === 'system-default'
        ? organizationOf(null)
        : undefined
  return !!from && from !== to
}
