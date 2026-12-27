import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isUserServeOnWindows } from './serve-wsl-projects'

// Empty on purpose: the default server sends no daily WSL event, so the app reports this for it.
const MARKER_FILE = 'served-by-orca-serve'

/** Best effort: a server that can't write the mark still serves. */
export async function markProfileServedByOrcaServe(userDataPath: string): Promise<void> {
  if (isUserServeOnWindows()) {
    await writeFile(join(userDataPath, MARKER_FILE), '').catch(() => {})
  }
}

export function wasProfileServedByOrcaServe(userDataPath: string): Promise<boolean> {
  return access(join(userDataPath, MARKER_FILE)).then(
    () => true,
    () => false
  )
}
