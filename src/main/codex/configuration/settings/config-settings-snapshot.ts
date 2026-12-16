import { join } from 'node:path'
import { observeAgentStateFile } from '../codex-path-observation'
import { getOrcaManagedCodexHomePath } from '../homes/codex-home-paths'
import {
  PROMOTED_STRUCTURED_KEYS,
  readPromotedSettingValuesFromContent
} from '../toml/config-toml-promoted-setting-values'
import {
  writeCodexSettingsBaseline,
  type CodexSourceOwnership,
  type CodexSettingsConflict
} from './config-settings-baseline'
import { readCodexRegistrationBaseline } from './config-plugin-registration-promotion'
import { startCodexNativeSourceCheck } from './codex-native-source-check'

export type CodexSettingsBaselineSnapshotOptions = CodexSourceOwnership & {
  expectedPending?: string
  conflicts?: ReadonlyMap<string, CodexSettingsConflict>
  /** False for bootstrap baselines, which cannot establish canonical registration ownership. */
  mirroredRegistrations?: boolean
  /** Names copied from the canonical source in this mirror pass. */
  mirroredMcpServers?: ReadonlySet<string>
  mirroredMcpServerRoot?: boolean
  nativeSource?: boolean
  /** Source config whose native-source mark this pass trusted without resolving it. */
  confirmNativeSource?: string
}

/** Snapshot only after a successful mirror so pending runtime changes remain promotable. */
export function snapshotCodexRuntimeSettingsBaseline(
  runtimeHomePath = getOrcaManagedCodexHomePath(),
  options: CodexSettingsBaselineSnapshotOptions = {}
): boolean {
  try {
    const runtimeTomlPath = join(runtimeHomePath, 'config.toml')
    // An empty baseline lets the first Codex write be detected and promoted.
    const observation = observeAgentStateFile(runtimeTomlPath)
    if (observation.kind === 'indeterminate') {
      throw observation.error
    }
    const runtimeConfig = observation.kind === 'present' ? observation.value : ''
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
    writeCodexSettingsBaseline(
      runtimeHomePath,
      {
        source: options.source,
        excludedLinks: options.excludedLinks,
        settings,
        conflicts,
        registrations: options.mirroredRegistrations
          ? readCodexRegistrationBaseline(runtimeConfig)
          : new Map(),
        mcpServers: options.mirroredMcpServers ?? new Set(),
        mcpServerRoot: options.mirroredMcpServerRoot ?? false,
        nativeSource: options.nativeSource
      },
      options.expectedPending
    )
    if (options.confirmNativeSource) {
      startCodexNativeSourceCheck(runtimeHomePath, options.confirmNativeSource)
    }
    return true
  } catch (error) {
    console.warn('[codex-settings-promotion] failed to snapshot settings baseline', error)
    return false
  }
}
