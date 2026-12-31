import { useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getOrcaCloudTeamCapabilities } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  AUTOMATIC_UPDATE_MODES,
  automaticUpdateSettingsForMode,
  resolveAutomaticUpdateMode,
  type AutomaticUpdateMode
} from '../../../../../shared/updater/automatic-update-mode'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  getAutomaticUpdateModeDescription,
  getAutomaticUpdateModeLabel,
  getAutomaticUpdatesSettingCopy
} from './automatic-updates-copy'
import { resolveAutomaticUpdatesSettingState } from './automatic-updates-setting-state'
import { getAutomaticUpdatesSearchEntry } from './updates-search'
import { appStoreActions } from '@/store/actions'

export function AutomaticUpdatesSetting({
  appVersion = null,
  forceVisible = false
}: { appVersion?: string | null; forceVisible?: boolean } = {}): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStoreKey('settings', (settings) => resolveAutomaticUpdateMode(settings))
  const teamPolicy = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)?.teamPolicy
  )
  const [selfBuilt, setSelfBuilt] = useState(false)
  useEffect(() => {
    void window.api.updater.isSelfBuilt().then(setSelfBuilt).catch(console.error)
  }, [])
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const updateSettings = appStoreActions.updateSettingsOrThrow
  const labelId = useId()
  const descriptionId = useId()
  const [saving, setSaving] = useState(false)
  const { title, description } = getAutomaticUpdatesSettingCopy(t)

  const { teamDisabled, teamForced, teamMinimumRequired, effectiveMode } =
    resolveAutomaticUpdatesSettingState(mode, teamPolicy, appVersion)

  function selectMode(next: AutomaticUpdateMode): void {
    if (next === effectiveMode || (next === 'off' && teamMinimumRequired)) {
      return
    }
    setSaving(true)
    void updateSettings(automaticUpdateSettingsForMode(next))
      .catch(() => {
        toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
      })
      .finally(() => setSaving(false))
  }

  const modeDescription =
    selfBuilt && effectiveMode === 'auto'
      ? t(
          'updates.selfBuilt.neverAutomatic',
          'You built this Orca yourself, so updates never install by themselves.'
        )
      : getAutomaticUpdateModeDescription(effectiveMode, t)
  const locked = teamDisabled || teamForced

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getAutomaticUpdatesSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      {/* A team-locked row's control already says why, so it drops the mode description. */}
      <SettingsRow
        label={<span id={labelId}>{title}</span>}
        description={locked ? undefined : modeDescription}
        descriptionId={descriptionId}
        control={
          teamDisabled ? (
            <span className="text-settings-detail font-medium text-muted-foreground">
              {t('settings.automaticUpdates.teamDisabled', 'Disabled by your team')}
            </span>
          ) : teamForced ? (
            <span className="text-settings-detail font-medium text-muted-foreground">
              {t('settings.automaticUpdates.teamRequired', 'Required by your team')}
            </span>
          ) : (
            <SettingsSegmentedControl
              value={effectiveMode}
              onChange={selectMode}
              ariaLabelledBy={labelId}
              ariaDescribedBy={descriptionId}
              size="sm"
              options={AUTOMATIC_UPDATE_MODES.map((option) => ({
                value: option,
                label: getAutomaticUpdateModeLabel(option, t),
                disabled: !settingsLoaded || saving || (option === 'off' && teamMinimumRequired)
              }))}
            />
          )
        }
      />
    </SearchableSetting>
  )
}
