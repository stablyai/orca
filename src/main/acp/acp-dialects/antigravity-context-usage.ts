import {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readThresholdValue(value: unknown, windowTokens: number): number | undefined {
  if (typeof value === 'number') {
    const rounded = Math.round(value)
    return Number.isSafeInteger(rounded) && rounded > 0 && rounded < windowTokens
      ? rounded
      : undefined
  }
  if (typeof value === 'string') {
    return resolveAntigravityAutoCompactTokens(value, windowTokens)
  }
  return undefined
}

function readMetaThreshold(meta: unknown, windowTokens: number): number | undefined {
  if (!isRecord(meta)) {
    return undefined
  }
  for (const key of META_THRESHOLD_KEYS) {
    const found = readThresholdValue(meta[key], windowTokens)
    if (found !== undefined) {
      return found
    }
  }
  for (const containerKey of META_CONTAINER_KEYS) {
    const nested = meta[containerKey]
    if (!isRecord(nested)) {
      continue
    }
    if (nested.enabled === false) {
      return undefined
    }
    for (const key of [...META_THRESHOLD_KEYS, 'threshold', 'thresholdTokens', 'tokens']) {
      const found = readThresholdValue(nested[key], windowTokens)
      if (found !== undefined) {
        return found
      }
    }
  }
  return undefined
}

/** Prefer an agent-reported compaction threshold in `usage_update._meta`, falling back to
 *  `AGY_CLI_AUTO_COMPACT_OVERRIDE` from the launch environment when strictly below `update.size`. */
export function antigravityUsageAutoCompactAtTokens(
  update: UsageUpdate,
  launchEnv?: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform
): number | undefined {
  if (!Number.isFinite(update.size) || update.size <= 0) {
    return undefined
  }
  const reported = readMetaThreshold(update._meta, update.size)
  if (reported !== undefined) {
    return reported
  }
  const override = readAntigravityAutoCompactOverrideEnv(launchEnv, platform)
  return resolveAntigravityAutoCompactTokens(override, update.size)
}
