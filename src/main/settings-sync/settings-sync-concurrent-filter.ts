import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type {
  SettingsSyncCategories,
  SettingsSyncPayload
} from '../../shared/settings-sync/settings-sync-types'
import {
  extractPortablePayload,
  type LocalSyncPatch
} from '../../shared/settings-sync/settings-sync-allowlist'
import { getAllowlistSchemas } from '../../shared/settings-sync/settings-sync-schemas'
import { deepEqualSyncValue } from '../../shared/settings-sync/settings-sync-merge'

export function filterConcurrentEdits(args: {
  patch: LocalSyncPatch
  currentSettings: GlobalSettings
  currentUi: PersistedUIState
  currentKeybindings: SettingsSyncPayload['keybindings']
  effectiveCategories: SettingsSyncCategories
  ignoredKeys: readonly string[]
  expectedLocalBefore: SettingsSyncPayload
}): {
  settingsPatch: Partial<GlobalSettings>
  uiPatch: Partial<PersistedUIState>
  keybindingsPatch: SettingsSyncPayload['keybindings'] | null
  appliedKeys: string[]
  skippedKeys: string[]
  concurrentSkippedKeys: string[]
  hadConcurrentLocalEdit: boolean
} {
  const currentExtracted = extractPortablePayload({
    settings: args.currentSettings,
    ui: args.currentUi,
    keybindings: args.currentKeybindings,
    categories: args.effectiveCategories,
    ignoredKeys: args.ignoredKeys.length ? new Set(args.ignoredKeys) : undefined
  })
  const { platformRules } = getAllowlistSchemas()
  const bucket =
    process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
      ? process.platform
      : null

  let hadConcurrentLocalEdit = false
  const skippedConcurrent = new Set<string>()
  const filteredSettings: Record<string, unknown> = {}

  for (const [k, v] of Object.entries(args.patch.settingsPatch)) {
    // Scope is determined from the platform rule registry so a concurrent reset to undefined is detected.
    const inPlatform = Object.hasOwn(platformRules, k)
    const beforeVal =
      inPlatform && bucket
        ? args.expectedLocalBefore.platformSettings?.[bucket]?.[k]
        : args.expectedLocalBefore.settings[k]
    const nowVal =
      inPlatform && bucket
        ? currentExtracted.platformSettings?.[bucket]?.[k]
        : currentExtracted.settings[k]
    if (!deepEqualSyncValue(beforeVal, nowVal)) {
      hadConcurrentLocalEdit = true
      if (inPlatform && bucket) {
        skippedConcurrent.add(`platformSettings.${bucket}.${k}`)
      } else {
        skippedConcurrent.add(`settings.${k}`)
      }
      continue
    }
    filteredSettings[k] = v
  }

  const filteredUi: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args.patch.uiPatch)) {
    if (!deepEqualSyncValue(args.expectedLocalBefore.ui?.[k], currentExtracted.ui?.[k])) {
      hadConcurrentLocalEdit = true
      skippedConcurrent.add(`ui.${k}`)
      continue
    }
    filteredUi[k] = v
  }

  let keybindingsPatch = args.patch.keybindingsPatch
  if (
    keybindingsPatch !== null &&
    !deepEqualSyncValue(args.expectedLocalBefore.keybindings, currentExtracted.keybindings)
  ) {
    hadConcurrentLocalEdit = true
    keybindingsPatch = null
    skippedConcurrent.add('keybindings')
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Strict subset of validated settingsPatch.
    settingsPatch: filteredSettings as Partial<GlobalSettings>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Strict subset of validated uiPatch.
    uiPatch: filteredUi as Partial<PersistedUIState>,
    keybindingsPatch,
    appliedKeys: args.patch.appliedKeys.filter((k) => !skippedConcurrent.has(k)),
    skippedKeys: [...args.patch.skippedKeys, ...skippedConcurrent],
    concurrentSkippedKeys: [...skippedConcurrent],
    hadConcurrentLocalEdit
  }
}
