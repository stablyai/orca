import { readObservedFileSync as readFileSync } from '../../../filesystem/file-content-observation'

import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { HooksConfig } from './hook-config-schema'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type HooksJsonSnapshot = {
  /** null when the file does not exist, could not be read, or holds nothing but whitespace or NUL bytes. */
  raw: string | null
  config: HooksConfig | null
}

/** A hard crash can leave a just-replaced file at its new size holding only NUL bytes; no user data is in it. */
export function isBlankFileContent(raw: string): boolean {
  return /^[\s\0]*$/.test(raw)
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
  // Only confirmed absence (or a crash-blank file) permits an empty config; unreadable files must not be overwritten.
  try {
    const raw = readFileSync(configPath, 'utf-8')
    return isBlankFileContent(raw)
      ? { raw: null, config: {} }
      : { raw, config: parseHooksJsonText(raw) }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { raw: null, config: {} } : { raw: null, config: null }
  }
}

export function readHooksJson(configPath: string): HooksConfig | null {
  return readHooksJsonWithRaw(configPath).config
}
