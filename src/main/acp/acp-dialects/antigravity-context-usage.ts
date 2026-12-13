import {
  parseAntigravityAutoCompactOverride,
  readAntigravityAutoCompactOverrideEnv,
  resolveAntigravityAutoCompactTokens
} from '../../../shared/native-chat/settings/antigravity-auto-compact-override'
import type { UsageUpdate } from '../generated/acp-protocol.generated'

const META_THRESHOLD_KEYS = [
  'autoCompactAtTokens',
  'auto_compact_at_tokens',
  'autoCompactThreshold',
  'auto_compact_threshold',
  'compactionThreshold',
  'compaction_threshold',
  'compactsAtTokens',
  'compacts_at_tokens'
] as const

const META_CONTAINER_KEYS = ['autoCompact', 'auto_compact', 'compaction', 'antigravity'] as const

type MetaThresholdSelection =
  | { kind: 'absent' }
  | { kind: 'disabled' }
  | { kind: 'tokens'; tokens: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMetaThresholdTokens(value: unknown, windowTokens: number): number | undefined {
  if (typeof value === 'number') {
    const rounded = Math.round(value)
    return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : undefined
  }
  if (typeof value === 'string') {
    const parsed = parseAntigravityAutoCompactOverride(value)
    if (!parsed) {
      return undefined
    }
    const tokens =
      parsed.kind === 'tokens'
        ? parsed.tokens
        : Math.round((windowTokens * parsed.percentage) / 100)
    return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined
  }
  return undefined
}

function readMetaThreshold(meta: unknown, windowTokens: number): MetaThresholdSelection {
  if (!isRecord(meta)) {
    return { kind: 'absent' }
  }
  for (const key of META_THRESHOLD_KEYS) {
    const tokens = parseMetaThresholdTokens(meta[key], windowTokens)
    if (tokens !== undefined) {
      return { kind: 'tokens', tokens }
    }
  }
  for (const containerKey of META_CONTAINER_KEYS) {
    const nested = meta[containerKey]
    if (!isRecord(nested)) {
      continue
    }
    if (nested.enabled === false) {
      return { kind: 'disabled' }
    }
    for (const key of [...META_THRESHOLD_KEYS, 'threshold', 'thresholdTokens', 'tokens']) {
      const tokens = parseMetaThresholdTokens(nested[key], windowTokens)
      if (tokens !== undefined) {
        return { kind: 'tokens', tokens }
      }
    }
  }
  return { kind: 'absent' }
}

/** Prefer an agent-reported compaction threshold in `usage_update._meta`, falling back to
 *  `AGY_CLI_AUTO_COMPACT_OVERRIDE` only when metadata reports none; omit unless below `update.size`. */
export function antigravityUsageAutoCompactAtTokens(
  update: UsageUpdate,
  launchEnv?: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): number | undefined {
  if (!Number.isFinite(update.size) || update.size <= 0) {
    return undefined
  }
  const reported = readMetaThreshold(update._meta, update.size)
  if (reported.kind === 'disabled') {
    return undefined
  }
  if (reported.kind === 'tokens') {
    return reported.tokens < update.size ? reported.tokens : undefined
  }
  const override = readAntigravityAutoCompactOverrideEnv(launchEnv, platform)
  return resolveAntigravityAutoCompactTokens(override, update.size)
}
