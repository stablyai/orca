import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export class EngineSettingsError extends Error {
  override name = 'EngineSettingsError'
}

/** The token lives in an owner-only file, never in the plugin settings. */
export async function readEngineToken(file: string, platform = process.platform): Promise<string> {
  if (!file) {
    throw new EngineSettingsError('Set the engine token file in the plugin settings')
  }
  const path = /^~[/\\]/.test(file) ? join(homedir(), file.slice(2)) : file
  const info = await stat(path).catch(() => {
    throw new EngineSettingsError('Cannot read the engine token file')
  })
  if (platform !== 'win32' && info.mode & 0o077) {
    throw new EngineSettingsError(
      'The engine token file must be readable by its owner only (chmod 600)'
    )
  }
  const token = (await readFile(path, 'utf8')).trim()
  if (!token) {
    throw new EngineSettingsError('The engine token file is empty')
  }
  return token
}
