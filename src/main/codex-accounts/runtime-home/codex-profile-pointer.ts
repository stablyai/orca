import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'

/** Host Codex selection pointer, the counterpart of Claude's `claude-profiles/selected-host`. */
export function codexProfilePointerPath(userDataPath: string): string {
  return join(userDataPath, 'codex-runtime-home', 'selected-host')
}

/** `home` is the selected managed CODEX_HOME, '' for System default, or null with no host accounts. */
export function writeCodexProfilePointer(userDataPath: string, home: string | null): void {
  const pointerPath = codexProfilePointerPath(userDataPath)
  if (home === null) {
    rmSync(pointerPath, { force: true })
    return
  }
  try {
    if (readFileSync(pointerPath, 'utf8') === home) {
      return
    }
  } catch {
    // Missing or unreadable pointer: write it.
  }
  mkdirSync(dirname(pointerPath), { recursive: true, mode: 0o700 })
  writeFileAtomically(pointerPath, home, { mode: 0o600 })
}
