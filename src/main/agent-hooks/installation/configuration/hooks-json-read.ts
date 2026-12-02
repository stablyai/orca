import { readFile } from 'node:fs/promises'
import {
  observeFileContent,
  observeFileReadError,
  readObservedFileSync as readFileSync
} from '../../../filesystem/file-content-observation'

import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import type { AgentHookInstallFailureKind } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HooksConfig } from './hook-config-schema'
import { getHookConfigReadFailureKind } from './hook-config-failure'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type HookConfigDecode<T> = { config: T | null; failureKind?: AgentHookInstallFailureKind }

export type HookConfigSnapshot<T> = HookConfigDecode<T> & {
  /** null when the file does not exist or could not be read. */
  raw: string | null
}

export type HooksJsonSnapshot = HookConfigSnapshot<HooksConfig>

function parseHooksJson(raw: string): HookConfigDecode<HooksConfig> {
  // JSON.parse rejects a decoded UTF-8 BOM.
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  try {
    const parsed = JSON.parse(content)
    return { config: isPlainObject(parsed) ? parsed : null }
  } catch {
    return { config: null, failureKind: 'parse' }
  }
}

export function parseHooksJsonText(raw: string): HooksConfig | null {
  return parseHooksJson(raw).config
}

// Generation guards need raw bytes and parsed config from the same read to detect concurrent saves.
export function readHooksJsonWithRaw(configPath: string): HooksJsonSnapshot {
  // Only confirmed absence permits an empty config; unreadable files must not be overwritten.
  try {
    const raw = readFileSync(configPath, 'utf-8')
    return { raw, ...parseHooksJson(raw) }
  } catch (error) {
    return failedHookRead(error)
  }
}

export async function readHooksJsonWithRawAsync(configPath: string): Promise<HooksJsonSnapshot> {
  try {
    const raw = await readFile(configPath, 'utf8')
    observeFileContent(configPath, raw)
    return { raw, ...parseHooksJson(raw) }
  } catch (error) {
    observeFileReadError(configPath, error)
    return failedHookRead(error)
  }
}

function failedHookRead(error: unknown): HooksJsonSnapshot {
  if (isDefinitiveAbsence(error)) {
    return { raw: null, config: {} }
  }
  const failureKind = getHookConfigReadFailureKind(error)
  return { raw: null, config: null, ...(failureKind && { failureKind }) }
}

export function readHooksJson(configPath: string): HooksConfig | null {
  return readHooksJsonWithRaw(configPath).config
}
