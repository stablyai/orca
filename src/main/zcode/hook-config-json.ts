import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { editJsoncPath } from '#shared/json/jsonc-edit'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { readCrashNulFilledHookConfigBackup } from '../agent-hooks/installation/configuration/crash-nul-filled-hook-config-backup'
import { withHooksObjectAt } from '../agent-hooks/installation/configuration/hook-settings-shape'
import { isZCodeHooksEnabled, readZCodeEventMap, type ZCodeConfig } from './hook-settings'
import { isPlainRecord } from '#shared/validation/plain-record'

export type ZCodeConfigSource = {
  text: string | null
  config: ZCodeConfig
}

export function parseZCodeConfigText(
  text: string,
  diagnosticName: string,
  errors: ParseError[] = []
): ZCodeConfig | null {
  const parsed = parseJsonc(withoutByteOrderMark(text), errors)
  if (errors.length > 0) {
    console.warn(
      `Could not parse ${diagnosticName}: ${errors.map((e) => `offset ${e.offset} length ${e.length}`).join(', ')}`
    )
    return null
  }
  if (parsed === undefined) {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isPlainObject just proved this is a plain object; ZCodeConfig only adds optional keys over its index signature.
  return isPlainRecord(parsed) ? (parsed as ZCodeConfig) : null
}

/** Null text means the file is absent. */
export function toZCodeConfigSource(
  text: string | null,
  diagnosticName: string,
  errors?: ParseError[]
): ZCodeConfigSource | null {
  if (text === null) {
    return { text: null, config: {} }
  }
  const config = parseZCodeConfigText(text, diagnosticName, errors)
  return config === null ? null : { text, config }
}

export function readZCodeConfigSource(
  configPath: string,
  errors?: ParseError[]
): ZCodeConfigSource | null {
  let text: string
  try {
    text = readFileSync(configPath, 'utf-8')
  } catch (error) {
    // Only definitive absence is a fresh install; unreadable files must never be replaced by stub configs.
    return isDefinitiveAbsence(error) ? { text: null, config: {} } : null
  }
  const diagnosticName = `ZCode ${basename(configPath)}`
  return (
    readCrashNulFilledHookConfigBackup(configPath, text, (backupText) =>
      parseZCodeConfigText(backupText, `${diagnosticName}.bak`)
    ) ?? toZCodeConfigSource(text, diagnosticName, errors)
  )
}

/** Edit original JSON text so user key order/indentation survive. ZCode uses strict JSON.parse, so JSONC comments are unsupported. */
export function serializeZCodeConfig(originalText: string | null, nextConfig: ZCodeConfig): string {
  if (originalText === null) {
    return `${JSON.stringify(nextConfig, null, 2)}\n`
  }

  const previous = parseZCodeConfigText(originalText, 'ZCode config.json') ?? {}
  const previousEvents = readZCodeEventMap(previous)
  const nextEvents = readZCodeEventMap(nextConfig)

  let text = withHooksObjectAt(originalText, ['hooks'])
  text = withHooksObjectAt(text, ['hooks', 'events'])
  const nextEnabled = isZCodeHooksEnabled(nextConfig)
  if (isZCodeHooksEnabled(previous) !== nextEnabled) {
    text = editJsoncPath(text, ['hooks', 'enabled'], nextEnabled)
  }
  // Edit only changed events so unrelated user hook formatting stays untouched.
  for (const eventName of new Set([...Object.keys(previousEvents), ...Object.keys(nextEvents)])) {
    const nextValue = nextEvents[eventName]
    if (JSON.stringify(previousEvents[eventName]) === JSON.stringify(nextValue)) {
      continue
    }
    text = editJsoncPath(text, ['hooks', 'events', eventName], nextValue)
  }
  return text
}
