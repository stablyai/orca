import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'

// Unscoped state predates CODEX_HOME support and belongs only to ~/.codex.
export function codexHomeStateKey(home: string): string {
  const key = normalizeRuntimePathForLocalPlatform(resolve(home), process.platform)
  const fallback = normalizeRuntimePathForLocalPlatform(join(homedir(), '.codex'), process.platform)
  return key === fallback ? '' : createHash('sha256').update(key).digest('hex')
}

export function codexHomeStateFile(home: string, name: string): string {
  const key = codexHomeStateKey(home)
  return key ? `${name}-${key}.json` : `${name}.json`
}
