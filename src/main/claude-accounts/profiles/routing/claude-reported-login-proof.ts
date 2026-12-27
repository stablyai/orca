import type { ClaudeProfileRouter } from './claude-profile-router'
import { isClaudeFolderLoginForAccount } from '../../selection/observed-claude-managed-login'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../sign-in/claude-account-folder'

/** Whether a running Claude's folder still holds the login of that account slot, from this disk alone. */
export async function holdsClaudeSlotLogin(
  router: Pick<
    ClaudeProfileRouter,
    'savedAccount' | 'savedAccounts' | 'accountHome' | 'userHome' | 'systemDefaultLoginAsync'
  >,
  /** Null for System default. */
  accountId: string | null,
  /** Undefined when unknown; a session from before the last sign-in may speak for another login. */
  sessionStartedAt: number | undefined
): Promise<boolean> {
  if (accountId === null) {
    return (await router.systemDefaultLoginAsync()) !== null
  }
  const saved = router.savedAccount(accountId)
  if (
    !saved ||
    saved.signedOutAt !== undefined ||
    sessionStartedAt === undefined ||
    sessionStartedAt < saved.lastAuthenticatedAt
  ) {
    return false
  }
  const stateFile = await claudeStateFileAsync(router.accountHome(accountId), router.userHome)
  const login = await readClaudeFolderLoginAsync(stateFile)
  return login !== null && isClaudeFolderLoginForAccount(router.savedAccounts(), saved, login)
}
