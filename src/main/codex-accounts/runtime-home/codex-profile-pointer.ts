import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CODEX_PROFILE_POINTER_SEGMENTS } from '#shared/agent-accounts/codex/codex-profile-routing'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'

/** Host-side Codex selection pointer path under `userDataPath`, mirroring `claude-profiles/selected-host`. */
export function codexHostProfilePointerPath(userDataPath: string): string {
  return join(userDataPath, ...CODEX_PROFILE_POINTER_SEGMENTS)
}

/** Publishes the current host Codex account selection to the pointer file atomically.
 *  - No host managed accounts: removes the pointer file (missing file means System default).
 *  - System default selected: writes an empty string.
 *  - Managed account selected: writes its absolute `CODEX_HOME` path without a trailing newline. */
export function writeCodexHostSelectionPointer(
  pointerPath: string,
  hasHostManagedAccounts: boolean,
  selectedHomePath: string | null
): void {
  if (!hasHostManagedAccounts) {
    rmSync(pointerPath, { force: true })
    return
  }
  const next = selectedHomePath ?? ''
  if (!existsSync(pointerPath) || readFileSync(pointerPath, 'utf8') !== next) {
    mkdirSync(dirname(pointerPath), { recursive: true, mode: 0o700 })
    writeFileAtomically(pointerPath, next, { mode: 0o600 })
  }
}
