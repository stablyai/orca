import { resolveUntrackedCodexSetting } from './config-settings-conflict-resolution'
import type { CodexSettingsBaseline, CodexSettingsConflict } from './config-settings-baseline'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent,
  type TopLevelSettingValue
} from '../toml/config-toml-promoted-setting-values'
import {
  applyCodexRegistrationPromotions,
  planCodexRegistrationPromotion,
  readCodexRegistrationBaseline
} from './config-plugin-registration-promotion'
import { upsertPromotedSettingsInContent } from './codex-config-settings-upsert'
import { extractOrdinaryCodexSettings } from '../toml/config-toml-runtime-owned-sections'

export type PromotionCollectionContext = {
  baseline: CodexSettingsBaseline
  runtimeValues: ReadonlyMap<string, TopLevelSettingValue>
  systemValues: ReadonlyMap<string, TopLevelSettingValue>
  updates: Map<string, string>
  conflicts: Map<string, CodexSettingsConflict>
  runtimeValuesToPreserve: Map<string, string | null>
}

export function collectPromotionChanges(context: PromotionCollectionContext): void {
  for (const key of PROMOTED_STRUCTURED_KEYS) {
    const runtimeRaw = getComparableRaw(context.runtimeValues.get(key))
    const systemRaw = getComparableRaw(context.systemValues.get(key))
    if (runtimeRaw === undefined || systemRaw === undefined) {
      continue
    }

    const existingConflict = context.baseline.conflicts.get(key)
    if (existingConflict || !context.baseline.settings.has(key)) {
      const resolution = resolveUntrackedCodexSetting(runtimeRaw, systemRaw, existingConflict)
      if (resolution.action === 'promote-runtime') {
        context.updates.set(key, resolution.raw)
      } else if (resolution.action === 'preserve') {
        // Without an ancestor, preserve both values until a later edit resolves the conflict.
        context.conflicts.set(key, resolution.conflict)
        context.runtimeValuesToPreserve.set(key, runtimeRaw)
      }
      continue
    }

    if (runtimeRaw === null || runtimeRaw === context.baseline.settings.get(key)) {
      continue
    }
    // Canonical edits win when both sides changed from the known baseline.
    if (systemRaw !== context.baseline.settings.get(key)) {
      continue
    }
    context.updates.set(key, runtimeRaw)
  }
}

function getComparableRaw(value: TopLevelSettingValue | undefined): string | null | undefined {
  if (!value) {
    return null
  }
  return value.multiline ? undefined : value.raw
}

export function buildCodexSettingsBaselineFromRuntimeConfig(
  runtimeConfig: string,
  options: {
    conflicts?: ReadonlyMap<string, CodexSettingsConflict>
    mirroredRegistrations?: boolean
    mirroredMcpServers?: ReadonlySet<string>
    mirroredMcpServerRoot?: boolean
    nativeSource?: boolean
  }
): CodexSettingsBaseline {
  const conflicts = options.conflicts ?? new Map<string, CodexSettingsConflict>()
  const runtimeValues = readPromotedSettingValuesFromContent(runtimeConfig)
  const settings = new Map<string, string | null>()
  for (const key of PROMOTED_STRUCTURED_KEYS) {
    const value = runtimeValues.get(key)
    if (!conflicts.has(key) && !value?.multiline) {
      // Null distinguishes known absence from keys added by a later schema.
      settings.set(key, value?.raw ?? null)
    }
  }
  return {
    settings,
    conflicts,
    registrations: options.mirroredRegistrations
      ? readCodexRegistrationBaseline(runtimeConfig)
      : new Map(),
    mcpServers: options.mirroredMcpServers ?? new Set(),
    mcpServerRoot: options.mirroredMcpServerRoot ?? false,
    nativeSource: options.nativeSource
  }
}

export function buildNextPromotedSystemContent(
  computedFrom: string | null,
  runtimeContent: string,
  updates: Map<string, string>,
  baselineRegistrations: ReadonlyMap<string, ReadonlyMap<string, string>>
): { systemContent: string; nextContent: string } {
  // Seed missing or blank sources with all ordinary runtime settings so the next mirror retains them.
  const systemContent =
    computedFrom !== null && computedFrom.trim() !== ''
      ? computedFrom
      : extractOrdinaryCodexSettings(runtimeContent)
  const withPromotedSettings = upsertPromotedSettingsInContent(systemContent, updates)
  // Plan against the seeded content to avoid appending registration tables already copied from runtime.
  const nextContent = applyCodexRegistrationPromotions(
    withPromotedSettings,
    planCodexRegistrationPromotion(runtimeContent, withPromotedSettings, baselineRegistrations)
  )
  return { systemContent, nextContent }
}
