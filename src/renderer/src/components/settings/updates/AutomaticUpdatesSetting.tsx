import { useId, useState } from 'react'
import { Info } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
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

export function AutomaticUpdatesSetting(): React.JSX.Element {
  const t = useTranslate()
  const mode = useAppStore((state) => resolveAutomaticUpdateMode(state.settings))
  const teamPolicy = useAppStore(
    (state) => getOrcaCloudTeamCapabilities(state.orcaProfileAuthStatus)?.teamPolicy
  )
  const settingsLoaded = useAppStore((state) => state.settings !== null)
  const updateSettings = useAppStore((state) => state.updateSettingsOrThrow)
  const labelId = useId()
  const descriptionId = useId()
  const [saving, setSaving] = useState(false)
  const { title, description } = getAutomaticUpdatesSettingCopy(t)

  const teamDisabled = teamPolicy?.disableUpdates === true
  const teamForced = !teamDisabled && teamPolicy?.forceUpdates === true

  function selectMode(next: AutomaticUpdateMode): void {
    if (next === mode) {
      return
    }
    setSaving(true)
    void updateSettings(automaticUpdateSettingsForMode(next))
      .catch(() => {
        toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
      })
      .finally(() => setSaving(false))
  }

  const activeDescription = teamDisabled
    ? t('settings.automaticUpdates.idleTeamDisabled', 'Updates are disabled by your team.')
    : teamForced
      ? t(
          'settings.automaticUpdates.teamRequiredDescription',
          'Your team requires eligible Orca updates to be installed.'
        )
      : getAutomaticUpdateModeDescription(mode, t)

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={['update', 'automatic', 'behavior', 'disable', 'off', 'manual', 'check', 'install']}
    >
      <SettingsRow
        label={<span id={labelId}>{title}</span>}
        labelAccessory={
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('settings.automaticUpdates.info', 'About automatic updates')}
              >
                <Info className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4} className="max-w-xs">
              {description}
            </TooltipContent>
          </Tooltip>
        }
        description={<span id={descriptionId}>{activeDescription}</span>}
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
              value={mode}
              onChange={selectMode}
              ariaLabelledBy={labelId}
              ariaDescribedBy={descriptionId}
              size="sm"
              options={AUTOMATIC_UPDATE_MODES.map((option) => ({
                value: option,
                label: getAutomaticUpdateModeLabel(option, t),
                disabled: !settingsLoaded || saving
              }))}
            />
          )
        }
      />
    </SearchableSetting>
  )
}
