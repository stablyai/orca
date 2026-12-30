import { existsSync, readFileSync } from 'node:fs'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  readCrashNulFilledHookConfigBackup,
  toHookConfigSource
} from '../agent-hooks/installation/configuration/crash-nul-filled-hook-config-backup'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import { withHooksObjectAt } from '../agent-hooks/installation/configuration/hook-settings-shape'
import { editJsoncPath } from '../../shared/json/jsonc-edit'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { isPlainRecord } from '../../shared/validation/plain-record'

/** Devin documents config.json as JSONC; stock JSON.parse rejects comments. */
export function readDevinHooksSource(
  configPath: string,
  errors?: ParseError[]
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
    ) ?? toHookConfigSource(text, parseDevinHooksConfigText(text, 'Devin config.json', errors))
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

  const previous: unknown = parseJsonc(withoutByteOrderMark(originalText))
  const previousHooks =
    isPlainRecord(previous) && isPlainRecord(previous.hooks) ? previous.hooks : {}
  const nextHooks = nextConfig.hooks ?? {}

  let text = withHooksObjectAt(originalText, ['hooks'])
  // Leave unchanged events intact so their attached comments survive.
  for (const eventName of new Set([...Object.keys(previousHooks), ...Object.keys(nextHooks)])) {
    const nextValue = nextHooks[eventName]
    if (JSON.stringify(previousHooks[eventName]) === JSON.stringify(nextValue)) {
      continue
    }
    text = editEventEntries(text, ['hooks', eventName], previousHooks[eventName], nextValue)
  }
  return text
}

/** Drops and appends single entries, so the comments between the user's own survive. */
function editEventEntries(
  text: string,
  path: readonly string[],
  previous: unknown,
  next: readonly unknown[] | undefined
): string {
  if (!Array.isArray(previous) || next === undefined) {
    return editJsoncPath(text, path, next)
  }
  let kept = 0
  const dropped: number[] = []
  previous.forEach((entry, index) => {
    if (kept < next.length && JSON.stringify(entry) === JSON.stringify(next[kept])) {
      kept += 1
    } else {
      dropped.push(index)
    }
  })
  let edited = text
  for (const index of dropped.toReversed()) {
    edited = editJsoncPath(edited, [...path, index], undefined)
  }
  for (const entry of next.slice(kept)) {
    edited = editJsoncPath(edited, [...path, -1], entry)
  }
  return edited
}

export function parseDevinHooksConfigText(
  text: string,
  diagnosticName: string,
  errors: ParseError[] = []
): HooksConfig | null {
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
  return isPlainRecord(parsed) ? parsed : null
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
  if (!isPlainRecord(raw)) {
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
