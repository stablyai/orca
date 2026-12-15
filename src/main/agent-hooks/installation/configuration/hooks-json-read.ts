import { readObservedFileSync as readFileSync } from '../../../filesystem/file-content-observation'

import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { HooksConfig } from './hook-config-schema'
import { readCrashNulFilledHookConfigBackup } from './crash-nul-filled-hook-config-backup'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type HooksJsonSnapshot = {
  /** null when the file does not exist or could not be read. */
  raw: string | null
  config: HooksConfig | null
}

export function parseHooksJsonText(raw: string): HooksConfig | null {
  // JSON.parse rejects a decoded UTF-8 BOM.
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  try {
    const parsed = JSON.parse(content)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

// Generation guards need raw bytes and parsed config from the same read to detect concurrent saves.
export function readHooksJsonWithRaw(configPath: string): HooksJsonSnapshot {
  // Only confirmed absence permits an empty config; unreadable files must not be overwritten.
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { raw: null, config: {} } : { raw: null, config: null }
  }
  // raw stays the blank bytes on disk, so the write that follows replaces them.
  const config =
    readCrashNulFilledHookConfigBackup(configPath, raw, parseHooksJsonText)?.config ??
    parseHooksJsonText(raw)
  return { raw, config }
}

export function readHooksJson(configPath: string): HooksConfig | null {
  return readHooksJsonWithRaw(configPath).config
}
