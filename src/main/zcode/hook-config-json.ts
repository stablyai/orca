import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { applyEdits, modify } from 'jsonc-parser'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { getHookConfigReadFailureKind } from '../agent-hooks/installation/configuration/hook-config-failure'
import type { HookConfigSnapshot } from '../agent-hooks/installation/configuration/hooks-json-read'
import { decodeHooksJsonc } from '../agent-hooks/installation/configuration/hooks-jsonc-read'
import { isZCodeHooksEnabled, readZCodeEventMap, type ZCodeConfig } from './hook-settings'

export type ZCodeConfigSource = {
  text: string | null
  config: ZCodeConfig
}

export function parseZCodeConfigText(text: string, diagnosticName: string): ZCodeConfig | null {
  return decodeHooksJsonc(text, diagnosticName, {}).config
}

/** Null text means the file is absent. */
export function toZCodeConfigSource(
  text: string | null,
  diagnosticName: string
): ZCodeConfigSource | null {
  if (text === null) {
    return { text: null, config: {} }
  }
  const config = parseZCodeConfigText(text, diagnosticName)
  return config === null ? null : { text, config }
}

export function readZCodeConfigSnapshot(configPath: string): HookConfigSnapshot<ZCodeConfig> {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf-8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { raw: null, config: {} }
    }
    return { raw: null, config: null, failureKind: getHookConfigReadFailureKind(error) }
  }
  return { raw, ...decodeHooksJsonc(raw, `ZCode ${basename(configPath)}`, {}) }
}

const JSON_EDIT_FORMATTING = { formattingOptions: { insertSpaces: true, tabSize: 2 } } as const

/** Undefined removes the JSON key. */
function editJsonPath(text: string, path: readonly string[], value: unknown): string {
  return applyEdits(text, modify(text, [...path], value, JSON_EDIT_FORMATTING))
}

/** Edit original JSON text so user key order/indentation survive. ZCode uses strict JSON.parse, so JSONC comments are unsupported. */
export function serializeZCodeConfig(originalText: string | null, nextConfig: ZCodeConfig): string {
  if (originalText === null) {
    return `${JSON.stringify(nextConfig, null, 2)}\n`
  }

  const previous = parseZCodeConfigText(originalText, 'ZCode config.json') ?? {}
  const previousEvents = readZCodeEventMap(previous)
  const nextEvents = readZCodeEventMap(nextConfig)

  let text = originalText
  const nextEnabled = isZCodeHooksEnabled(nextConfig)
  if (isZCodeHooksEnabled(previous) !== nextEnabled) {
    text = editJsonPath(text, ['hooks', 'enabled'], nextEnabled)
  }
  // Edit only changed events so unrelated user hook formatting stays untouched.
  for (const eventName of new Set([...Object.keys(previousEvents), ...Object.keys(nextEvents)])) {
    const nextValue = nextEvents[eventName]
    if (JSON.stringify(previousEvents[eventName]) === JSON.stringify(nextValue)) {
      continue
    }
    text = editJsonPath(text, ['hooks', 'events', eventName], nextValue)
  }
  return text
}
