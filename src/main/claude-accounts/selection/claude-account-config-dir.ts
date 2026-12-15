import { stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { withClaudeConfigDir } from '../../../shared/agent-accounts/claude/claude-config-dirs'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  checkClaudeConfigFolder,
  claudeConfigFolderProblemMessage
} from '../profiles/claude-config-folder'
import type { ClaudeConfigDirRoutes } from '../profiles/routing/claude-profile-config-dirs'
import { getClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import type { ClaudeAccountStore } from './claude-account-selection'

type ConfigDirFields = Pick<
  ClaudeManagedAccountSummary,
  'configDir' | 'configDirChosen' | 'configDirProblem'
>

/** `~/.claude` reads faster than the full path in a settings row. */
function homeRelative(dir: string, userHome: string): string {
  const suffix = relative(userHome, resolve(dir))
  return suffix && !suffix.startsWith('..') && !isAbsolute(suffix) ? `~${sep}${suffix}` : dir
}

async function configDirFields(
  dir: string,
  chosen: string | undefined,
  userHome: string
): Promise<ConfigDirFields> {
  const problem = chosen ? await checkClaudeConfigFolder(chosen) : null
  return {
    configDir: homeRelative(dir, userHome),
    ...(chosen ? { configDirChosen: true as const } : {}),
    ...(problem ? { configDirProblem: problem } : {})
  }
}

/** Adds each host account's config folder, and System default's, for Settings to show. */
export async function withClaudeConfigDirFields(
  state: ClaudeRateLimitAccountsState
): Promise<ClaudeRateLimitAccountsState> {
  const router = getClaudeProfileRouter()
  if (!router) {
    return state
  }
  const { configDirs, userHome } = router
  const [system, accounts] = await Promise.all([
    configDirFields(router.systemDefaultHome(), configDirs.chosen(null), userHome),
    Promise.all(
      state.accounts.map(async (account) =>
        account.managedAuthRuntime === 'wsl'
          ? account
          : {
              ...account,
              ...(await configDirFields(
                configDirs.account(account.id),
                configDirs.chosen(account.id),
                userHome
              ))
            }
      )
    )
  ])
  return {
    ...state,
    accounts,
    systemDefaultConfigDir: system.configDir,
    ...(system.configDirChosen ? { systemDefaultConfigDirChosen: true } : {}),
    ...(system.configDirProblem ? { systemDefaultConfigDirProblem: system.configDirProblem } : {})
  }
}

/** Where the folder picker opens: the folder this account uses now. */
export function currentClaudeConfigDir(accountId: string | null): string | undefined {
  const configDirs = getClaudeProfileRouter()?.configDirs
  return accountId === null
    ? (configDirs?.systemDefault() ?? configDirs?.inherited())
    : configDirs?.account(accountId)
}

/** The folder to save, or null for the default; throws a message the user can act on. */
async function chosenClaudeConfigDir(
  configDirs: ClaudeConfigDirRoutes,
  dir: string
): Promise<string | null> {
  const trimmed = dir.trim()
  if (!isAbsolute(trimmed)) {
    throw new Error('Choose a folder by its full path.')
  }
  const problem = await checkClaudeConfigFolder(trimmed)
  if (problem) {
    throw new Error(claudeConfigFolderProblemMessage(trimmed, problem))
  }
  if (configDirs.isAccountFolder(trimmed)) {
    throw new Error("Orca's own account folders can't be used here.")
  }
  // An explicit default would still change Claude's Keychain identity, so store none.
  return resolve(trimmed) === resolve(configDirs.inherited()) ? null : trimmed
}

/** null accountId addresses System default; a null dir restores the default folder. */
export async function saveClaudeConfigDir(
  store: ClaudeAccountStore,
  list: () => ClaudeRateLimitAccountsState,
  accountId: string | null,
  dir: string | null
): Promise<ClaudeRateLimitAccountsState> {
  const router = getClaudeProfileRouter()
  const hostAccount = (): boolean =>
    store
      .getSettings()
      .claudeManagedAccounts.some(
        (saved) => saved.id === accountId && saved.managedAuthRuntime !== 'wsl'
      )
  if (!router || (accountId !== null && !hostAccount())) {
    throw new Error('Config folders work only for Claude accounts on this computer.')
  }
  const chosen = dir === null ? null : await chosenClaudeConfigDir(router.configDirs, dir)
  if (accountId === null && chosen !== null && router.configDirs.inheritsShellConfigDir()) {
    throw new Error(
      'Your shell sets CLAUDE_CONFIG_DIR. Remove it from your shell startup file to choose a folder here.'
    )
  }
  // Read after the folder check so a change saved meanwhile is kept.
  const next = withClaudeConfigDir(store.getSettings().claudeConfigDirs, accountId, chosen)
  if (next) {
    store.updateSettings({ claudeConfigDirs: next }, { notifyListeners: true })
    // Re-point a set-up account now, so the next agent does not start on the old folder.
    const home = accountId === null ? null : router.accountHome(accountId)
    if (accountId !== null && home && (await stat(home).catch(() => null))?.isDirectory()) {
      await router.prepareAccount(accountId)
    }
  }
  return list()
}
