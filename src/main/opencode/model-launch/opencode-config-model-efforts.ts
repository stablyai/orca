import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { MAX_HASHED_CONFIG_BYTES } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { OPENCODE_DEFAULT_VARIANT, openCodeVariantLabel } from './opencode-model-catalog-listing'
import { openCodeModelConfigFiles } from './opencode-model-config-files'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const CONFIG_JSON_LIMITS = { structuralTokens: 64 * 1024, nestingDepth: 32 } as const
const MAX_EFFORTS_PER_MODEL = 32
const MAX_EFFORT_VALUE_LENGTH = 64
type ModelEffortState = {
  providerId: string
  variants?: Map<string, boolean>
  reasoning?: string[]
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const isValidEffort = (v: unknown): v is string =>
  nonEmpty(v) && v.trim().length <= MAX_EFFORT_VALUE_LENGTH

function formatEfforts(levels: readonly string[]): AgentSessionOptionChoice[] {
  const unique = [...new Set(levels)].slice(0, MAX_EFFORTS_PER_MODEL)
  const values = unique.includes(OPENCODE_DEFAULT_VARIANT)
    ? unique
    : [...unique, OPENCODE_DEFAULT_VARIANT]
  return values.map((value) => ({ value, label: openCodeVariantLabel(value) }))
}

function parseJsoncObject(text: string): Record<string, unknown> | null {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text
  if (Buffer.byteLength(clean, 'utf8') > MAX_HASHED_CONFIG_BYTES) {
    return null
  }
  try {
    assertJsonTextStructureWithinLimits(clean, CONFIG_JSON_LIMITS)
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(clean, errors, { allowTrailingComma: true })
    return errors.length === 0 && isPlainRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function collectProviderEfforts(
  providers: unknown,
  models: Map<string, ModelEffortState>,
  customProviders: Set<string>
): void {
  if (!isPlainRecord(providers)) {
    return
  }
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!providerId || !isPlainRecord(provider)) {
      continue
    }
    if (nonEmpty(provider.npm) || nonEmpty(provider.package)) {
      customProviders.add(providerId)
    }
    if (!isPlainRecord(provider.models)) {
      continue
    }
    for (const [modelKey, raw] of Object.entries(provider.models)) {
      if (!modelKey || !isPlainRecord(raw)) {
        continue
      }
      const id = `${providerId}/${modelKey}`
      const state = models.get(id) ?? { providerId }
      let touched = false
      if (Array.isArray(raw.variants)) {
        for (const item of raw.variants) {
          if (isPlainRecord(item) && isValidEffort(item.id)) {
            ;(state.variants ??= new Map()).set(item.id.trim(), true)
            touched = true
          }
        }
      } else if (isPlainRecord(raw.variants)) {
        for (const [variant, cfg] of Object.entries(raw.variants)) {
          if (isValidEffort(variant)) {
            ;(state.variants ??= new Map()).set(
              variant.trim(),
              !(isPlainRecord(cfg) && cfg.disabled === true)
            )
            touched = true
          }
        }
      }
      const caps = isPlainRecord(raw.capabilities) ? raw.capabilities : null
      if (caps && Object.hasOwn(caps, 'reasoning')) {
        const r = caps.reasoning
        if (r === false || (isPlainRecord(r) && r.supported === false)) {
          state.reasoning = []
          touched = true
        } else if (isPlainRecord(r) && r.supported === true && Array.isArray(r.effort)) {
          const levels = r.effort
            .filter(isValidEffort)
            .map((e) => e.trim())
            .slice(0, MAX_EFFORTS_PER_MODEL)
          state.reasoning = r.toggle === true && levels.length > 0 ? ['none', ...levels] : levels
          touched = true
        } else if (r === true || (isPlainRecord(r) && r.supported === true)) {
          delete state.reasoning
        }
      }
      if (touched) {
        models.set(id, state)
      }
    }
  }
}

async function readConfigText(path: string): Promise<string | null> {
  const opened = await openLocalRegularFile(path).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    return opened.stats.size <= MAX_HASHED_CONFIG_BYTES
      ? (
          await readLocalFileBounded(opened.handle, MAX_HASHED_CONFIG_BYTES, opened.stats.size)
        ).toString('utf8')
      : null
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** Reads per-model effort menus declared in OpenCode 1.x/2.x config files and inline config. */
export async function readOpenCodeConfigModelEfforts(input: {
  env: Readonly<Record<string, string>>
  homePath: string
  directory: string
  configFiles?: ReadonlyMap<string, Buffer>
}): Promise<ReadonlyMap<string, AgentSessionOptionChoice[]>> {
  const inline = readEnvironmentVariable(input.env, 'OPENCODE_CONFIG_CONTENT')?.trim()
  if (input.configFiles && input.configFiles.size === 0 && !inline) {
    return new Map()
  }
  const texts = input.configFiles
    ? openCodeModelConfigFiles(input).map(
        (file) => input.configFiles?.get(file)?.toString('utf8') ?? null
      )
    : await Promise.all(openCodeModelConfigFiles(input).map(readConfigText))
  const states = new Map<string, ModelEffortState>()
  const custom = new Set<string>()
  for (const text of inline ? [...texts, inline] : texts) {
    const config = text ? parseJsoncObject(text) : null
    if (config) {
      collectProviderEfforts(config.provider, states, custom)
      collectProviderEfforts(config.providers, states, custom)
    }
  }
  const efforts = new Map<string, AgentSessionOptionChoice[]>()
  for (const [id, state] of states) {
    const enabled = [...(state.variants?.entries() ?? [])].filter(([, on]) => on).map(([k]) => k)
    if (state.reasoning !== undefined) {
      const combined = [
        ...state.reasoning.filter((l) => state.variants?.get(l) !== false),
        ...enabled
      ]
      efforts.set(id, combined.length ? formatEfforts(combined) : [])
    } else if (state.variants?.size && custom.has(state.providerId)) {
      // Built-in providers merge config variants over base levels, so leave them for ACP probing.
      efforts.set(id, enabled.length ? formatEfforts(enabled) : [])
    }
  }
  return efforts
}
