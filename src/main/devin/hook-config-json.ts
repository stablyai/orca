import { readFileSync } from 'node:fs'
import { applyEdits, modify, parse as parseJsonc } from 'jsonc-parser'
import {
  isPlainObject,
  type HookConfigSnapshot
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { getHookConfigReadFailureKind } from '../agent-hooks/installation/configuration/hook-config-failure'
import { decodeHooksJsonc } from '../agent-hooks/installation/configuration/hooks-jsonc-read'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'

/** Devin documents config.json as JSONC; stock JSON.parse rejects comments. */
export function readDevinHooksSource(configPath: string): HookConfigSnapshot<HooksConfig> {
  let raw: string
  try {
    raw = readFileSync(configPath, 'utf-8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { raw: null, config: {} }
    }
    return { raw: null, config: null, failureKind: getHookConfigReadFailureKind(error) }
  }
  return { raw, ...decodeHooksJsonc(raw, 'Devin config.json', null) }
}

/** Edit JSONC in place to preserve user comments, key order, and formatting. */
export function serializeDevinHooksConfig(
  originalText: string | null,
  nextConfig: HooksConfig
): string {
  if (originalText === null) {
    return `${JSON.stringify(nextConfig, null, 2)}\n`
  }

  const previous = parseJsonc(originalText) as HooksConfig | undefined
  const previousHooks = isPlainObject(previous?.hooks) ? (previous.hooks ?? {}) : {}
  const nextHooks = nextConfig.hooks ?? {}

  let text = originalText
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
  return text
}

export function parseDevinHooksConfigText(
  text: string,
  diagnosticName: string
): HooksConfig | null {
  return decodeHooksJsonc(text, diagnosticName, null).config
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
