import { digestFileContent } from '../../../filesystem/file-content-observation'
import { isDeepStrictEqual } from 'node:util'
import { codexHomeStateKey } from '../homes/codex-home-state'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent
} from '../toml/config-toml-promoted-setting-values'
import { readCodexRegistrationBaseline } from './config-plugin-registration-promotion'
import {
  isGuestCarryForwardEmpty,
  type CodexSettingsBaseline,
  type CodexSettingsConflict
} from './config-settings-baseline'

export type CodexSettingsPromotionPlan = {
  previousSource?: CodexSettingsBaseline
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
  runtimeValuesToPreserve: ReadonlyMap<string, string | null>
  /** MCP names the previous mirror copied from the canonical source. */
  mirroredMcpServers: ReadonlySet<string>
  mirroredMcpServerRoot: boolean
  /** A pass found ~/.codex outside any WSL distro; the baseline records it to skip that check later. */
  nativeSource?: boolean
  systemHomePath?: string
  confirmNativeSource?: string
  /** Raw runtime config observed when this promotion plan was computed (null when absent). */
  observedRuntimeConfig?: string | null
}

export function baselineSettings(
  runtimeConfig: string,
  conflicts: ReadonlyMap<string, CodexSettingsConflict>
) {
  const runtimeValues = readPromotedSettingValuesFromContent(runtimeConfig)
  const settings = new Map<string, string | null>()
  for (const key of PROMOTED_STRUCTURED_KEYS) {
    const value = runtimeValues.get(key)
    if (!conflicts.has(key) && !value?.multiline) {
      // Null distinguishes known absence from keys added by a later schema.
      settings.set(key, value?.raw ?? null)
    }
  }
  return settings
}

// Record both sides before replacing config.toml so either interrupted state can be identified.
export function stageSourceChange(
  previous: CodexSettingsBaseline,
  before: string | null,
  after: string,
  systemHomePath: string,
  ownership: { names: ReadonlySet<string>; ownsRoot: boolean }
): CodexSettingsBaseline {
  return {
    ...previous,
    pendingSourceChange: {
      before: before === null ? null : digestFileContent(before),
      after: digestFileContent(after),
      sourceHomeKey: codexHomeStateKey(systemHomePath),
      mcpServers: [...ownership.names],
      mcpServerRoot: ownership.ownsRoot
    }
  }
}

export function recoverSourceChange(
  baseline: CodexSettingsBaseline,
  config: string | null
): CodexSettingsBaseline {
  const pending = baseline.pendingSourceChange
  if (!pending) {
    return baseline
  }
  const hash = config === null ? null : digestFileContent(config)
  if (hash === pending.before) {
    return baseline
  }
  if (config === null || hash !== pending.after) {
    throw new Error('Codex config changed during an interrupted CODEX_HOME switch.')
  }
  const conflicts = new Map<string, CodexSettingsConflict>()
  return {
    settings: baselineSettings(config, conflicts),
    conflicts,
    registrations: readCodexRegistrationBaseline(config),
    tracksRegistrations: true,
    sourceHomeKey: pending.sourceHomeKey,
    mcpServers: new Set(pending.mcpServers),
    mcpServerRoot: pending.mcpServerRoot
  }
}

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
    previousSource: baseline,
    observedRuntimeConfig: runtimeConfig,
    mirroredMcpServers: baseline.mcpServers,
    mirroredMcpServerRoot: baseline.mcpServerRoot
  }
}
