import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaUserDataPath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { assertOwnedHostCodexManagedHomePath } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'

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
          return ['sessions', 'archived_sessions'].flatMap((dirName) => {
            const dirPath = join(accountHome, dirName)
            try {
              // Why: a redirected sessions root could make usage scan unrelated, unbounded trees.
              return lstatSync(dirPath).isDirectory() ? [dirPath] : []
            } catch {
              return []
            }
          })
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}
