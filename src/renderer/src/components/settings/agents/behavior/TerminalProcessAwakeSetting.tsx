import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useTranslate } from '../../../../i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  getTerminalProcessAwakeDescription,
  getTerminalProcessAwakeSearchKeywords,
  getTerminalProcessAwakeTitle,
  TERMINAL_PROCESS_AWAKE_SEARCH_ENTRY_ID
} from './terminal-process-awake-copy'

type TerminalProcessAwakeSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalProcessAwakeSetting({
  settings,
  updateSettings
}: TerminalProcessAwakeSettingProps): React.JSX.Element {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
  const title = getTerminalProcessAwakeTitle(t)
  const description = blocked
    ? t('settings.keepAwake.teamDisabled', 'Keep computer awake is turned off by your team.')
    : getTerminalProcessAwakeDescription(t)

  return (
    <SearchableSetting
      id={TERMINAL_PROCESS_AWAKE_SEARCH_ENTRY_ID}
      title={title}
      description={description}
      keywords={getTerminalProcessAwakeSearchKeywords(t)}
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={!blocked && settings.keepComputerAwakeWhileTerminalProcessesRun === true}
        disabled={blocked}
        onChange={(keepComputerAwakeWhileTerminalProcessesRun) =>
          updateSettings({ keepComputerAwakeWhileTerminalProcessesRun })
        }
      />
    </SearchableSetting>
  )
}
