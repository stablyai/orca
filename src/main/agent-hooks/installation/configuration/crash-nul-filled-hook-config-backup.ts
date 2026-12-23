import { lstatSync } from 'node:fs'
import { readObservedFileSync } from '../../../filesystem/file-content-observation'
import {
  isBlankFileContent,
  isCrashBlankedFileContent
} from '../../../../shared/file-content/blank-file-content'
import { resolveHooksJsonWritePath } from './hook-config-write-path'

export function toHookConfigSource<T>(
  text: string,
  config: T | null
): { text: string; config: T } | null {
  return config === null ? null : { text, config }
}

/**
 * The user's settings in a crash-blanked hook config survive only in its rolling `.bak`, so the
 * edit starts from that `.bak` when it is a regular, non-blank file `parse` accepts. The writer
 * still compares against the bytes on disk, so the rebuilt config replaces the NULs. Null leaves
 * any other file to the caller's usual parse.
 */
export function readCrashNulFilledHookConfigBackup<T>(
  configPath: string,
  text: string,
  parse: (backupText: string) => T | null
): { text: string; config: T } | null {
  if (!isCrashBlankedFileContent(text)) {
    return null
  }
  try {
    const backupPath = `${resolveHooksJsonWritePath(configPath)}.bak`
    // The writers refuse to replace a symlinked .bak, so it is never Orca's backup.
    if (!lstatSync(backupPath).isFile()) {
      return null
    }
    const backupText = readObservedFileSync(backupPath, 'utf-8')
    return isBlankFileContent(backupText) ? null : toHookConfigSource(backupText, parse(backupText))
  } catch {
    return null
  }
}
