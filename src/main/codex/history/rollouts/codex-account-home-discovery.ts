import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { assertOwnedHostCodexManagedHomePath } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { HISTORY_DIRECTORIES } from '../shared-store/codex-account-history-fastpath'

export function ownedCodexRolloutRoots(home: string): string[] {
  return [...HISTORY_DIRECTORIES].flatMap((name) => {
    const rootPath = join(home, name)
    try {
      // Why: a redirected root could make usage scan unrelated, unbounded trees.
      return lstatSync(rootPath).isDirectory() ? [rootPath] : []
    } catch {
      return []
    }
  })
}

// Enumerate disk to include retired accounts without a settings store; WSL scans its own homes.
export function getCodexAccountHomeRolloutRoots(): string[] {
  const accountsRoot = join(getOrcaUserDataPath(), 'codex-accounts')
  try {
    return readdirSync(accountsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const accountHome = join(accountsRoot, entry.name, 'home')
        try {
          assertOwnedHostCodexManagedHomePath({
            candidatePath: accountHome,
            managedAccountsRoot: accountsRoot,
            systemCodexHomePath: getSystemCodexHomePath(),
            expectedAccountId: entry.name
          })
          return ownedCodexRolloutRoots(accountHome)
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}
