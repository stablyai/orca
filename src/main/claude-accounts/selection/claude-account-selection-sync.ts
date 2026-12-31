import { readClaudeOAuthCredentials } from '../../rate-limits/providers/claude/claude-oauth-credentials'
import { resolveLoginShellEnvironment } from '../../shell-environment/login-shell-environment'
import type { ClaudeAccountRuntime, ClaudeAccountSettings } from './claude-account-selection'
import type { ClaudeAccountSelectionTarget } from './runtime-selection'
import type { ClaudeAccountFolderRemoval } from '../runtime-auth/runtime-auth-types'
import { withManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'

type ClaudeSelectionPointer = Pick<
  ClaudeAccountSettings,
  'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'
>

/** What a selection change left: `moved` (it reached new launches), `unchanged`, or `unknown` (it
 *  failed and the earlier selection could not be restored and republished either). */
export type ClaudeSelectionOutcome = 'moved' | 'unchanged' | 'unknown'

/** Saves and publishes `next` as one step: if either fails, restores `previous` and its publication,
 *  then rethrows, so no selection stands that new launches do not follow. Before the original error
 *  is rethrown, `restoreSettled` hears `moved` once the restore is republished, or `unknown` when the
 *  restore fails too. */
async function applyClaudeSelectionOrRestore(
  runtimeAuth: Pick<ClaudeAccountRuntime, 'syncForCurrentSelection' | 'publishAll'>,
  saveSettings: (patch: Partial<ClaudeAccountSettings>) => void,
  change: { previous: ClaudeSelectionPointer; next: ClaudeSelectionPointer },
  target: ClaudeAccountSelectionTarget | undefined,
  restoreSettled: (outcome: Exclude<ClaudeSelectionOutcome, 'unchanged'>) => void
): Promise<void> {
  try {
    saveSettings(pointer(change.next))
    await runtimeAuth.syncForCurrentSelection(target)
  } catch (error) {
    try {
      saveSettings(pointer(change.previous))
      await runtimeAuth.publishAll()
    } catch (restoreError) {
      console.warn('[claude-accounts] Could not restore the Claude selection:', restoreError)
      restoreSettled('unknown')
      throw error
    }
    restoreSettled('moved')
    throw error
  }
}

function pointer(selection: ClaudeSelectionPointer): ClaudeSelectionPointer {
  return {
    activeClaudeManagedAccountId: selection.activeClaudeManagedAccountId,
    activeClaudeManagedAccountIdsByRuntime: selection.activeClaudeManagedAccountIdsByRuntime
  }
}

/** `applyClaudeSelectionOrRestore` bound to one selection's runtime, settings and failure report. */
export function claudeSelectionApplier(
  runtimeAuth: () => Pick<ClaudeAccountRuntime, 'syncForCurrentSelection' | 'publishAll'>,
  saveSettings: (patch: Partial<ClaudeAccountSettings>) => void,
  restoreSettled: (outcome: Exclude<ClaudeSelectionOutcome, 'unchanged'>) => void
) {
  return (
    previous: ClaudeSelectionPointer,
    target: ClaudeAccountSelectionTarget | undefined,
    next: ClaudeSelectionPointer
  ): Promise<void> =>
    applyClaudeSelectionOrRestore(
      runtimeAuth(),
      saveSettings,
      { previous, next },
      target,
      restoreSettled
    )
}

/** The read usage already makes for this account; an unreadable store is no answer. */
export async function accountHoldsNoLogin(home: string): Promise<boolean> {
  if ((await resolveLoginShellEnvironment()).CLAUDE_SECURESTORAGE_CONFIG_DIR !== undefined) {
    return false
  }
  const login = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: home,
    keychainConfigDir: home
  })
  const now = Date.now()
  const accessExpired =
    !login.token || (login.accessTokenExpiresAt !== undefined && login.accessTokenExpiresAt <= now)
  const refreshExpired =
    !login.hasRefreshableCredentials ||
    (login.refreshTokenExpiresAt !== undefined && login.refreshTokenExpiresAt <= now)
  return accessExpired && refreshExpired && !login.unavailable
}

export const CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE =
  "Orca couldn't delete this Claude account's folder. Quit any Claude running in this account, then remove it again."

export const CLAUDE_WSL_FOLDER_LEFT_MESSAGE =
  'Removed the account, but Orca could not delete its Claude folder in WSL. Delete it there to remove its sign-in.'

// No folder cleanup would delete was checked, so a folder found there may hold another sign-in.
/** Names the items so they can be deleted in Keychain Access; Orca keeps no record of them after removal. */
export function claudeKeychainLeftMessage(services: readonly string[]): string {
  return `Removed the account, but Orca couldn't delete its Claude sign-in from the macOS Keychain, so it stays on this Mac. To delete it, remove these items in Keychain Access: ${services.join(', ')}.`
}

export const CLAUDE_WSL_FOLDER_UNCHECKED_MESSAGE =
  "Removed the account. Orca couldn't confirm which Claude folder in WSL holds its sign-in, so it deleted nothing in WSL. Don't delete anything there unless you know whose sign-in it is."

/** What to tell the person when removal left part of the sign-in behind; none when all of it went. */
export function claudeFolderCleanupWarning(folder: ClaudeAccountFolderRemoval): string | undefined {
  if (folder === 'removed') {
    return undefined
  }
  if (typeof folder === 'object') {
    return claudeKeychainLeftMessage(folder.keychainLeft)
  }
  return folder === 'left' ? CLAUDE_WSL_FOLDER_LEFT_MESSAGE : CLAUDE_WSL_FOLDER_UNCHECKED_MESSAGE
}

export const CLAUDE_SELECTION_NOT_RESTORED_MESSAGE =
  'Orca also could not select it again, so new Claude launches may use System default; check the selected account.'

/** Deletes the account's folder; 'left' when deleting a WSL folder failed, 'unchecked' when no WSL
 *  folder was checked (null) or the home moved off the checked one, so none is deleted. If deletion throws, the account stays, so `restore` puts
 *  back the selection removal moved before the in-use error is thrown. */
export async function removeClaudeAccountFolderOrRestore(
  runtimeAuth: Pick<ClaudeAccountRuntime, 'removeAccountFolder'>,
  accountId: string,
  target: ClaudeAccountSelectionTarget,
  restore: false | (() => Promise<void>),
  verifiedWslHome?: string | null
): Promise<ClaudeAccountFolderRemoval> {
  try {
    return await runtimeAuth.removeAccountFolder(accountId, target, verifiedWslHome)
  } catch (error) {
    console.warn('[claude-accounts] Could not delete the account folder:', error)
    const restored =
      !restore ||
      (await restore().then(
        () => true,
        (restoreError: unknown) => {
          console.warn('[claude-accounts] Could not restore the Claude selection:', restoreError)
          return false
        }
      ))
    throw new Error(
      restored
        ? CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE
        : `${CLAUDE_ACCOUNT_FOLDER_IN_USE_MESSAGE} ${CLAUDE_SELECTION_NOT_RESTORED_MESSAGE}`
    )
  }
}

/** Drops a removed account's record and its display name. */
export function claudeAccountRemovalPatch(
  settings: Pick<ClaudeAccountSettings, 'claudeManagedAccounts' | 'managedAccountDisplayNames'>,
  accountId: string
): Partial<ClaudeAccountSettings> {
  const names = withManagedAccountDisplayName(
    settings.managedAccountDisplayNames,
    'claude',
    accountId,
    null
  )
  return {
    claudeManagedAccounts: settings.claudeManagedAccounts.filter((entry) => entry.id !== accountId),
    ...(names ? { managedAccountDisplayNames: names } : {})
  }
}
