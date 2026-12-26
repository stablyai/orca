import { useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  MOTION_PRESET_SELECTION_NONE,
  type MotionPresetByTarget,
  type MotionPresetSelection
} from '../../../../../shared/motion/motion-settings-types'
import { MOTION_TARGET_IDS, type MotionTargetId } from '../../../../../shared/motion/motion-presets'
import { usePluginMotionPresets } from '@/store/plugins/appearance/plugin-motion-presets'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSearchableSelect } from '../form-controls/SettingsSearchableSelect'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getMotionPresetSearchEntry } from './appearance-theme-slot-search'

function targetLabel(targetId: MotionTargetId, t: Translate): string {
  if (targetId === 'rightSidebar.activityBar') {
    return t(
      'auto.components.settings.PluginMotionPresetSetting.activityBar',
      'Right sidebar activity bar'
    )
  }
  return t(
    'auto.components.settings.PluginMotionPresetSetting.chatSegments',
    'Chat sidebar segments'
  )
}

function isMotionPresetSelectionValue(value: string): value is MotionPresetSelection {
  return value === MOTION_PRESET_SELECTION_NONE || value.startsWith('plugin:')
}

/** One picker per motion target; `none` keeps the official Orca look with no added motion. */
export function PluginMotionPresetSetting({
  settings,
  updateSettings,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const presets = usePluginMotionPresets()
  const current = settings.motionPresetByTarget
  const hasAnyPreset = presets.length > 0
  const hasAnySelection = Object.values(current ?? {}).some(
    (selection) => selection !== undefined && selection !== MOTION_PRESET_SELECTION_NONE
  )
  if (!hasAnyPreset && !hasAnySelection) {
    return null
  }
  const defaultLabel = t(
    'auto.components.settings.PluginMotionPresetSetting.officialDefault',
    'Official Orca (no motion)'
  )
  const description = t(
    'auto.components.settings.PluginMotionPresetSetting.description',
    'Motion presets come from enabled plugins. If a plugin is disabled, removed, or its preset fails validation, Orca falls back to its default look.'
  )
  const select = (targetId: MotionTargetId, value: string): void => {
    if (pending || !isMotionPresetSelectionValue(value)) {
      return
    }
    setPending(true)
    // Why only this target: main merges the patch into its authoritative map, so another target's
    // newer choice and a plugin-removal cleanup are never overwritten by this snapshot.
    const next: MotionPresetByTarget = { [targetId]: value }
    void Promise.resolve(updateSettings({ motionPresetByTarget: next }))
      .catch((error: unknown) => {
        console.error('Failed to update motion preset:', error)
      })
      .finally(() => setPending(false))
  }
  const targets = MOTION_TARGET_IDS.filter((targetId) => {
    const optionsForTarget = presets.filter((preset) => preset.targets.includes(targetId))
    const selection = current?.[targetId]
    return (
      optionsForTarget.length > 0 ||
      (selection !== undefined && selection !== MOTION_PRESET_SELECTION_NONE)
    )
  })

  return (
    <>
      {targets.map((targetId) => {
        const optionsForTarget = presets.filter((preset) => preset.targets.includes(targetId))
        const selection = current?.[targetId] ?? MOTION_PRESET_SELECTION_NONE
        const resolution = optionsForTarget.find((preset) => preset.id === selection)
        const value = resolution ? selection : MOTION_PRESET_SELECTION_NONE
        const unavailable = selection !== MOTION_PRESET_SELECTION_NONE && resolution === undefined
        const label = targetLabel(targetId, t)
        const searchEntry = getMotionPresetSearchEntry()
        return (
          <SearchableSetting
            key={targetId}
            title={label}
            description={description}
            keywords={searchEntry.keywords}
            forceVisible={forceVisible}
          >
            <SettingsRow
              label={label}
              description={description}
              note={
                unavailable
                  ? t(
                      'auto.components.settings.PluginMotionPresetSetting.unavailable',
                      'The selected preset is unavailable; using the official Orca default.'
                    )
                  : undefined
              }
              control={
                <SettingsSearchableSelect
                  ariaLabel={label}
                  value={value}
                  disabled={pending}
                  allowReselect={unavailable}
                  onValueChange={(next) => select(targetId, next)}
                  searchPlaceholder={t(
                    'auto.components.settings.PluginMotionPresetSetting.search',
                    'Search motion presets…'
                  )}
                  groups={[
                    {
                      key: 'motion-presets',
                      options: [
                        { value: MOTION_PRESET_SELECTION_NONE, label: defaultLabel },
                        ...optionsForTarget.map((preset) => ({
                          value: preset.id,
                          label: preset.label,
                          detail: preset.pluginName,
                          keywords: [preset.pluginName, preset.label]
                        }))
                      ]
                    }
                  ]}
                />
              }
            />
          </SearchableSetting>
        )
      })}
    </>
  )
}
