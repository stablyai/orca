import { randomUUID } from 'node:crypto'
import {
  CLAUDE_SETUP_TOKEN_INVALID_MESSAGE,
  isClaudeSetupToken
} from '../../../shared/agent-accounts/claude/claude-setup-token'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import type { ClaudeAccountSettings } from '../selection/claude-account-selection'
import type { ClaudeAccountRegistrationDeps } from './claude-account-registration'
import { writeClaudeSetupToken } from './claude-setup-token-settings'

// Matches a renamed account too, so replacing a token never leaves the expired one behind.
function findSetupTokenAccount(
  { claudeManagedAccounts, managedAccountDisplayNames }: ClaudeAccountSettings,
  label: string
): ClaudeManagedAccount | undefined {
  const wanted = label.toLowerCase()
  return claudeManagedAccounts.find(
    ({ id, email, setupTokenAddedAt }) =>
      setupTokenAddedAt &&
      [email, getManagedAccountDisplayName(managedAccountDisplayNames, 'claude', id)].some(
        (name) => name?.toLowerCase() === wanted
      )
  )
}

/** Adds a host account that runs on a `claude setup-token` token, or replaces the token of the
 *  setup-token account already saved under `label`. */
export async function addClaudeSetupTokenAccount(
  deps: ClaudeAccountRegistrationDeps,
  label: string,
  token: string
): Promise<ClaudeRateLimitAccountsState> {
  if (!isClaudeSetupToken(token)) {
    throw new Error(CLAUDE_SETUP_TOKEN_INVALID_MESSAGE)
  }
  const { store, rateLimits, runtimeAuth, selection } = deps
  const target = { runtime: 'host' } as const
  const saved = findSetupTokenAccount(store.getSettings(), label)
  const accountId = saved?.id ?? randomUUID()
  try {
    const folder = await runtimeAuth.prepareAccountFolder(accountId, target)
    await writeClaudeSetupToken(folder.readPath, token)
    const now = Date.now()
    const account: ClaudeManagedAccount = {
      id: accountId,
      email: saved?.email ?? label,
      managedAuthPath: folder.readPath,
      managedAuthRuntime: 'host',
      wslDistro: null,
      wslLinuxAuthPath: null,
      authMethod: 'unknown',
      createdAt: saved?.createdAt ?? now,
      updatedAt: now,
      lastAuthenticatedAt: now,
      setupTokenAddedAt: now
    }
    const accounts = store.getSettings().claudeManagedAccounts
    selection.saveSettings({
      claudeManagedAccounts: saved
        ? accounts.map((entry) => (entry.id === accountId ? account : entry))
        : [...accounts, account]
    })
  } catch (error) {
    if (!selection.findAccount(accountId)) {
      await runtimeAuth
        .removeAccountFolder(accountId, target)
        .catch((cleanupError: unknown) =>
          console.warn(
            '[claude-accounts] Could not delete an unfinished account folder:',
            cleanupError
          )
        )
    }
    throw error
  }
  rateLimits.evictInactiveClaudeCache(accountId)
  await runtimeAuth.syncForCurrentSelection(target)
  selection.refreshUsage(undefined, target)
  return selection.list()
}
