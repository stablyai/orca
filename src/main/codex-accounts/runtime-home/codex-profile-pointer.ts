import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CODEX_PROFILE_POINTER_SEGMENTS } from '#shared/agent-accounts/codex/codex-profile-routing'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'

/** Host-side Codex selection pointer path under `userDataPath`, mirroring `claude-profiles/selected-host`. */
export function codexHostProfilePointerPath(userDataPath: string): string {
  return join(userDataPath, ...CODEX_PROFILE_POINTER_SEGMENTS)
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
  if (!hasHostManagedAccounts) {
    await rm(pointerPath, { force: true })
    return
  }
  const next = selectedHomePath ?? ''
  if ((await readFile(pointerPath, 'utf8').catch(() => null)) === next) {
    return
  }
  await mkdir(dirname(pointerPath), { recursive: true, mode: 0o700 })
  const temporary = `${pointerPath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, next, { mode: 0o600, flag: 'wx' })
    await renameFileWithWindowsRetryAsync(temporary, pointerPath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}
