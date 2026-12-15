import { existsSync, readFileSync } from 'node:fs'
import { applyEdits, modify, parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isPlainObject } from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  readCrashNulFilledHookConfigBackup,
  toHookConfigSource
} from '../agent-hooks/installation/configuration/crash-nul-filled-hook-config-backup'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'

/** Devin documents config.json as JSONC; stock JSON.parse rejects comments. */
export function readDevinHooksConfig(configPath: string): HooksConfig | null {
  return readDevinHooksSource(configPath)?.config ?? null
}

export function readDevinHooksSource(
  configPath: string
): { text: string | null; config: HooksConfig } | null {
  if (!existsSync(configPath)) {
    return { text: null, config: {} }
  }

  let text: string
  try {
    text = readFileSync(configPath, 'utf-8')
  } catch {
    return null
  }
  return (
    readCrashNulFilledHookConfigBackup(configPath, text, (backupText) =>
      parseDevinHooksConfigText(backupText, 'Devin config.json.bak')
    ) ?? toHookConfigSource(text, parseDevinHooksConfigText(text, 'Devin config.json'))
  )
}

/** Edit JSONC in place to preserve user comments, key order, and formatting. */
export function serializeDevinHooksConfig(
  originalText: string | null,
  nextConfig: HooksConfig
): string {
  if (originalText === null) {
    return `${JSON.stringify(nextConfig, null, 2)}\n`
  }

  const bom = originalText.startsWith('\uFEFF') ? '\uFEFF' : ''
  let text = withoutByteOrderMark(originalText)
  const previous: unknown = parseJsonc(text)
  const previousHooks =
    isPlainObject(previous) && isPlainObject(previous.hooks) ? previous.hooks : {}
  const nextHooks = nextConfig.hooks ?? {}

  // Leave unchanged events intact so their attached comments survive.
  for (const eventName of new Set([...Object.keys(previousHooks), ...Object.keys(nextHooks)])) {
    const nextValue = nextHooks[eventName]
    if (JSON.stringify(previousHooks[eventName]) === JSON.stringify(nextValue)) {
      continue
    }
    text = applyEdits(
      text,
      // jsonc-parser removes a key when its replacement is undefined.
      modify(text, ['hooks', eventName], nextValue, {
        formattingOptions: { insertSpaces: true, tabSize: 2 }
      })
    )
  }
  return `${bom}${text}`
}

export function parseDevinHooksConfigText(
  text: string,
  diagnosticName: string
): HooksConfig | null {
  const errors: ParseError[] = []
  // Devin loads a config.json saved with a BOM; jsonc-parser reports it as a syntax error.
  const parsed = parseJsonc(withoutByteOrderMark(text), errors)
  if (errors.length > 0) {
    console.warn(
      `Could not parse ${diagnosticName}: ${errors.map((e) => `offset ${e.offset} length ${e.length}`).join(', ')}`
    )
    return null
  }
  if (parsed === undefined) {
    return null
  }
  return isPlainObject(parsed) ? parsed : null
}

/** Devin imports Claude hooks by default, so surface that overlap explicitly. */
export function readConfigFromOrcaOverlapDetail(
  config: HooksConfig & { read_config_from?: unknown }
): string | null {
  if (!isClaudeConfigImportEnabled(config.read_config_from)) {
    return null
  }

  return 'Devin read_config_from.claude is enabled; imported Claude hooks may fire alongside Devin hooks.'
}

function isClaudeConfigImportEnabled(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === true) {
    return true
  }
  if (raw === false) {
    return false
  }
  if (Array.isArray(raw)) {
    return raw.includes('claude')
  }
  if (!isPlainObject(raw)) {
    return false
  }
  return raw.claude !== false
}

export function mergeHookInstallDetail(base: string | null, extra: string | null): string | null {
  if (!extra) {
    return base
  }
  if (!base) {
    return extra
  }
  return `${base} ${extra}`
}
