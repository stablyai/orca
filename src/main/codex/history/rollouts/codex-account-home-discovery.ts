import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { assertOwnedHostCodexManagedHomePath } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'

const CODEX_SESSION_SUBDIRS = ['sessions', 'archived_sessions'] as const

/** Existing real sessions/archived_sessions folders; redirected roots are skipped. */
export function getCodexHomeSessionDirectories(home: string): string[] {
  return CODEX_SESSION_SUBDIRS.flatMap((dirName) => {
    const dirPath = join(home, dirName)
    try {
      // Why: a redirected sessions root could make usage scan unrelated, unbounded trees.
      return lstatSync(dirPath).isDirectory() ? [dirPath] : []
    } catch {
      return []
    }
  })
}

// Enumerate disk to include retired accounts without a settings store; WSL scans its own homes.
export function getCodexAccountHomeSessionDirectories(): string[] {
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
          return getCodexHomeSessionDirectories(accountHome)
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}
