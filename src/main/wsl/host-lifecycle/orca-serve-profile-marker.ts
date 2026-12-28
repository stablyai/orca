import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isUserServeOnWindows } from './serve-wsl-projects'

// Empty on purpose: the default server sends no daily WSL event, so the app reports this for it.
const MARKER_FILE = 'served-by-orca-serve'

/** Best effort: a server that can't write the mark still serves. */
export async function markProfileServedByOrcaServe(userDataPath: string): Promise<void> {
  if (isUserServeOnWindows()) {
    await writeFile(join(userDataPath, MARKER_FILE), '').catch(() => {})
  }
}

/** Undefined when that can't be told: a wrong "no" would count this profile as done with it. */
export function wasProfileServedByOrcaServe(userDataPath: string): Promise<boolean | undefined> {
  return access(join(userDataPath, MARKER_FILE)).then(
    () => true,
    (error: unknown) => (isDefinitiveAbsence(error) ? false : undefined)
  )
}
