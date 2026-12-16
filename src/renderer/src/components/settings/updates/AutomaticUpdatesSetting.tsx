import { useId, useState } from 'react'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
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

  const modeDescription = getAutomaticUpdateModeDescription(effectiveMode, t)
  const locked = teamDisabled || teamForced

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getAutomaticUpdatesSearchEntry().keywords}
      forceVisible={forceVisible}
    >
      {/* What the chosen mode does is a tooltip, so the row stays one line: hovering the label or
          the control opens it, and so does keyboard focus on a mode. Screen readers get it as the
          control's description. A team-locked row has no tooltip; its team line explains it. */}
      <SettingsRow
        label={
          locked ? (
            <span id={labelId}>{title}</span>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span id={labelId}>{title}</span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4} className="max-w-xs">
                {modeDescription}
              </TooltipContent>
            </Tooltip>
          )
        }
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
            <Tooltip>
              {/* A wrapper is the trigger: focus on any mode bubbles to it, and the tooltip's
                  data-state can't replace the control's own. */}
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <SettingsSegmentedControl
                    value={effectiveMode}
                    onChange={selectMode}
                    ariaLabelledBy={labelId}
                    ariaDescribedBy={descriptionId}
                    size="sm"
                    options={AUTOMATIC_UPDATE_MODES.map((option) => ({
                      value: option,
                      label: getAutomaticUpdateModeLabel(option, t),
                      disabled:
                        !settingsLoaded || saving || (option === 'off' && teamMinimumRequired)
                    }))}
                  />
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4} className="max-w-xs">
                {modeDescription}
              </TooltipContent>
            </Tooltip>
          )
        }
      />
      {locked ? null : (
        <span id={descriptionId} className="sr-only">
          {modeDescription}
        </span>
      )}
    </SearchableSetting>
  )
}
