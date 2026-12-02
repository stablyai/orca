import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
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
    | 'terminalIssueKeyLinkDefault'
    | 'terminalIssueKeyLinkPreferredTracker'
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
  const issueKeyOpenLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueKeyOpenLabel',
    'Issue key click'
  )
  const issueKeyOpenDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueKeyOpenDescription',
    'Where Cmd/Ctrl-click opens a Linear or Jira issue key such as ENG-123.'
  )
  const issueKeyTrackerLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueKeyTrackerLabel',
    'Issue tracker'
  )
  const issueKeyTrackerDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueKeyTrackerDescription',
    'Which tracker opens an issue key whose prefix both Linear and Jira use.'
  )
  const issueInOrcaLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueInOrcaLabel',
    'Orca'
  )
  const issueInBrowserLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.issueInBrowserLabel',
    'Browser'
  )
  const linearTrackerLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.linearTrackerLabel',
    'Linear'
  )
  const jiraTrackerLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.jiraTrackerLabel',
    'Jira'
  )
  const autoTrackerLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.autoTrackerLabel',
    'Auto'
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
          label={issueKeyOpenLabel}
          description={issueKeyOpenDescription}
          control={
            <SettingsSegmentedControl<'orca' | 'browser'>
              value={settings.terminalIssueKeyLinkDefault ?? 'orca'}
              onChange={(value) => updateSettings({ terminalIssueKeyLinkDefault: value })}
              ariaLabel={issueKeyOpenLabel}
              size="sm"
              options={[
                { value: 'orca', label: issueInOrcaLabel },
                { value: 'browser', label: issueInBrowserLabel }
              ]}
            />
          }
        />
        <SettingsRow
          label={issueKeyTrackerLabel}
          description={issueKeyTrackerDescription}
          control={
            <SettingsSegmentedControl<'auto' | 'linear' | 'jira'>
              value={settings.terminalIssueKeyLinkPreferredTracker ?? 'auto'}
              onChange={(value) => updateSettings({ terminalIssueKeyLinkPreferredTracker: value })}
              ariaLabel={issueKeyTrackerLabel}
              size="sm"
              options={[
                { value: 'auto', label: autoTrackerLabel },
                { value: 'linear', label: linearTrackerLabel },
                { value: 'jira', label: jiraTrackerLabel }
              ]}
            />
          }
        />
      </SettingsGroup>
    </SearchableSetting>
  )
}
