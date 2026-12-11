import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  normalizeFileLinkOpenPlacement,
  type FileLinkOpenPlacement
} from '../../../../../../shared/file-links/file-link-open-placement'
import { useTranslate } from '@/i18n/use-translate'
import { BROWSER_TERMINAL_LINK_ACTIONS_SETTINGS_TARGET_ID } from '@/components/settings/navigation/settings-navigation-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsRow, SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { getTerminalLinkActionSearchKeywords } from './browser-terminal-link-action-search'
import {
  terminalLinkClickBehaviorFor,
  type TerminalLinkClickBehavior
} from '../../../terminal-pane/links/gestures/terminal-link-click-behavior'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

type BrowserTerminalLinkActionsSettingProps = {
  settings: Pick<
    GlobalSettings,
    | 'terminalLinkActionPopoverEnabled'
    | 'terminalLinkClickBehavior'
    | 'terminalUrlMiddleClickBehavior'
    | 'fileLinkOpenPlacement'
  >
  isMac: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function BrowserTerminalLinkActionsSetting({
  settings,
  isMac,
  updateSettings
}: BrowserTerminalLinkActionsSettingProps): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.title',
    'Terminal URL clicks'
  )
  const description = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.descriptionV2',
    'Control clicks on detected URLs printed in terminal panes and chat transcripts.'
  )
  const behavior = terminalLinkClickBehaviorFor(settings)
  const plainClickLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickLabel',
    'Plain click'
  )
  const plainClickDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickDescription',
    'Choose whether a left-click shows actions, opens the URL, or leaves it to the terminal. Cmd/Ctrl-click always opens directly.'
  )
  const plainClickAriaLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickAriaLabel',
    'Plain click URL behavior'
  )
  const middleClickLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.middleClickLabel',
    'Middle click'
  )
  const middleClickDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.middleClickDescription',
    'Choose what a mouse-wheel click does on a detected terminal URL.'
  )
  const middleClickAriaLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.middleClickAriaLabel',
    'Middle click'
  )
  const actionsLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.actionsLabel',
    'Actions'
  )
  const openUrlLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.openUrlLabel',
    'Open URL'
  )
  const leaveToTerminalLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.leaveToTerminalLabel',
    'Leave to terminal'
  )
  const fileLinkPlacementLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.fileLinkPlacementLabel',
    'File link placement'
  )
  const fileLinkPlacementDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.fileLinkPlacementDescription',
    'Choose whether clicking a file link in a terminal or chat opens beside it in a split or as a tab in the current group.'
  )
  const fileLinkPlacementAriaLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.fileLinkPlacementAriaLabel',
    'File link placement'
  )
  const splitRightLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.splitRightLabel',
    'Split right'
  )
  const currentGroupLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.currentGroupLabel',
    'Current group'
  )

  return (
    <SearchableSetting
      id={BROWSER_TERMINAL_LINK_ACTIONS_SETTINGS_TARGET_ID}
      title={title}
      description={description}
      keywords={getTerminalLinkActionSearchKeywords({ isMac }, t)}
    >
      <SettingsGroup title={title} description={description}>
        <SettingsRow
          label={plainClickLabel}
          description={plainClickDescription}
          alignTop
          control={
            <SettingsSegmentedControl<TerminalLinkClickBehavior>
              value={behavior}
              onChange={(value) => updateSettings({ terminalLinkClickBehavior: value })}
              ariaLabel={plainClickAriaLabel}
              size="sm"
              options={[
                { value: 'actions', label: actionsLabel },
                { value: 'open', label: openUrlLabel },
                { value: 'none', label: leaveToTerminalLabel }
              ]}
            />
          }
        />
        <SettingsRow
          label={middleClickLabel}
          description={middleClickDescription}
          control={
            <SettingsSegmentedControl<TerminalLinkClickBehavior>
              value={settings.terminalUrlMiddleClickBehavior ?? 'open'}
              onChange={(value) => updateSettings({ terminalUrlMiddleClickBehavior: value })}
              ariaLabel={middleClickAriaLabel}
              size="sm"
              options={[
                { value: 'actions', label: actionsLabel },
                { value: 'open', label: openUrlLabel },
                { value: 'none', label: leaveToTerminalLabel }
              ]}
            />
          }
        />
        <SettingsRow
          label={fileLinkPlacementLabel}
          description={fileLinkPlacementDescription}
          control={
            <SettingsSegmentedControl<FileLinkOpenPlacement>
              value={normalizeFileLinkOpenPlacement(settings.fileLinkOpenPlacement)}
              onChange={(value) => updateSettings({ fileLinkOpenPlacement: value })}
              ariaLabel={fileLinkPlacementAriaLabel}
              size="sm"
              options={[
                { value: 'split', label: splitRightLabel },
                { value: 'current-group', label: currentGroupLabel }
              ]}
            />
          }
        />
      </SettingsGroup>
    </SearchableSetting>
  )
}
