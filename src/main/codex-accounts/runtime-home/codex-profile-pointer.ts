import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CODEX_PROFILE_POINTER_SEGMENTS } from '#shared/agent-accounts/codex/codex-profile-routing'
import { renameFileWithWindowsRetryAsync } from '#shared/file-write/windows-retry-file-operations'
import { isPermissionError } from '../../filesystem/permission-errors'
import { grantDirAclAsync } from '../../windows/windows-directory-acl'

/** Host-side Codex selection pointer path under `userDataPath`, mirroring `claude-profiles/selected-host`. */
export function codexHostProfilePointerPath(userDataPath: string): string {
  return join(userDataPath, ...CODEX_PROFILE_POINTER_SEGMENTS)
}

async function runWithWindowsDirAclRetry(
  dirPath: string,
  operation: () => Promise<void>
): Promise<void> {
  try {
    await operation()
  } catch (error) {
    if (process.platform !== 'win32' || !isPermissionError(error)) {
      throw error
    }
    try {
      // Chromium can reset inherited userData ACLs after startup; repair the parent and retry once.
      await grantDirAclAsync(dirPath)
    } catch {
      // Preserve the original write error when ACL repair fails.
      throw error
    }
    await operation()
  }
}

/** Publishes the current host Codex account selection to the pointer file atomically.
 *  - No host managed accounts: removes the pointer file (missing file means System default).
 *  - System default selected: writes an empty string.
 *  - Managed account selected: writes its absolute `CODEX_HOME` path without a trailing newline. */
export async function writeCodexHostSelectionPointer(
  pointerPath: string,
  hasHostManagedAccounts: boolean,
  selectedHomePath: string | null
): Promise<void> {
  const parentDir = dirname(pointerPath)
  if (!hasHostManagedAccounts) {
    await runWithWindowsDirAclRetry(parentDir, () => rm(pointerPath, { force: true }))
    return
  }
  const next = selectedHomePath ?? ''
  if ((await readFile(pointerPath, 'utf8').catch(() => null)) === next) {
    return
  }
  await runWithWindowsDirAclRetry(parentDir, async () => {
    await mkdir(parentDir, { recursive: true, mode: 0o700 })
    const temporary = `${pointerPath}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, next, { mode: 0o600, flag: 'wx' })
      await renameFileWithWindowsRetryAsync(temporary, pointerPath)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      throw error
    }
  })
}
