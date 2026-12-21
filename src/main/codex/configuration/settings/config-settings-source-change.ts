import { isDeepStrictEqual } from 'node:util'
import { readPromotedSettingValuesFromContent } from '../toml/config-toml-promoted-setting-values'
import { readCodexRegistrationBaseline } from './config-plugin-registration-promotion'
import { isGuestCarryForwardEmpty, type CodexSettingsBaseline } from './config-settings-baseline'
import type { CodexSettingsPromotionPlan } from './config-settings-promotion'

export function emptyPromotionPlan(): CodexSettingsPromotionPlan {
  return {
    conflicts: new Map(),
    runtimeValuesToPreserve: new Map(),
    mirroredMcpServers: new Set(),
    mirroredMcpServerRoot: false
  }
}

// Only a clean mirror can switch sources. A pending edit must survive until its home returns.
export function planCodexSourceChange(
  baseline: CodexSettingsBaseline,
  runtimeConfig: string
): CodexSettingsPromotionPlan {
  const settings = readPromotedSettingValuesFromContent(runtimeConfig)
  if (
    baseline.conflicts.size ||
    (baseline.guestCarryForward && !isGuestCarryForwardEmpty(baseline.guestCarryForward)) ||
    [...settings].some(
      ([key, value]) => !value.multiline && value.raw !== baseline.settings.get(key)
    ) ||
    !isDeepStrictEqual(readCodexRegistrationBaseline(runtimeConfig), baseline.registrations)
  ) {
    throw new Error(
      'Codex settings sync paused until pending edits can sync to the previous CODEX_HOME.'
    )
  }
  return {
    ...emptyPromotionPlan(),
    observedRuntimeConfig: runtimeConfig,
    mirroredMcpServers: baseline.mcpServers,
    mirroredMcpServerRoot: baseline.mcpServerRoot
  }
}
