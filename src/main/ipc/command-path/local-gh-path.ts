import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export function localGhPathFile(): string | null {
  const profile = process.env.ORCA_USER_DATA_PATH
  return profile ? path.join(profile, 'github-cli-path.json') : null
}

export function isLocalGhPath(value: unknown): value is string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) {
    return false
  }
  // A native Windows selection must not point into a WSL or network share.
  return process.platform !== 'win32' || /^[a-z]:[\\/].+\.exe$/i.test(value)
}

// Desktop and the local runtime can be separate processes. Read the same profile-local
// preference without putting a command in synced settings or changing the terminal PATH.
export async function readLocalGhPath(): Promise<string | null> {
  const file = localGhPathFile()
  if (!file) {
    return null
  }
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return isLocalGhPath(value) ? value : null
  } catch (error) {
    if (isDefinitiveAbsence(error) || error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}
