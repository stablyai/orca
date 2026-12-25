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
    'auto.components.settings.BrowserTerminalLinkActionsSetting.titleV2',
    'File and URL link clicks'
  )
  const description = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.descriptionV3',
    'Choose how links and file paths open in terminals and chats.'
  )
  const behavior = terminalLinkClickBehaviorFor(settings)
  const plainClickLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickLabel',
    'Plain click'
  )
  const plainClickDescription = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickDescriptionV2',
    'Choose what a click does. Cmd/Ctrl-click always opens the link directly.'
  )
  const plainClickAriaLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickAriaLabelV2',
    'Plain click link behavior'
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
    'auto.components.settings.BrowserTerminalLinkActionsSetting.actionsLabelV2',
    'Show actions'
  )
  const openLinkLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.openLinkLabel',
    'Open link'
  )
  const defaultBehaviorLabel = t(
    'auto.components.settings.BrowserTerminalLinkActionsSetting.defaultBehaviorLabel',
    'Use default behavior'
  )
  const plainClickNoneLabel = isMac
    ? t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.requireCmdClickForFilesLabel',
        'Require ⌘-click for files'
      )
    : t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.requireCtrlClickForFilesLabel',
        'Require Ctrl-click for files'
      )
  const plainClickNoneHint = isMac
    ? t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickNoneWebLinkHintMac',
        'Terminal web links also need ⌘-click. Web links in chats still open on a plain click.'
      )
    : t(
        'auto.components.settings.BrowserTerminalLinkActionsSetting.plainClickNoneWebLinkHintNonMac',
        'Terminal web links also need Ctrl-click. Web links in chats still open on a plain click.'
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
          className="[&>div:first-child]:basis-48"
          label={plainClickLabel}
          description={plainClickDescription}
          note={
            behavior === 'none' ? (
              <p role="note" className="mt-1 select-text text-xs text-muted-foreground">
                {plainClickNoneHint}
              </p>
            ) : undefined
          }
          alignTop
          control={
            <SettingsSegmentedControl<TerminalLinkClickBehavior>
              value={behavior}
              onChange={(value) => updateSettings({ terminalLinkClickBehavior: value })}
              ariaLabel={plainClickAriaLabel}
              size="sm"
              wrap
              options={[
                { value: 'actions', label: actionsLabel },
                { value: 'open', label: openLinkLabel },
                { value: 'none', label: plainClickNoneLabel }
              ]}
            />
          }
        />
        <SettingsRow
          className="[&>div:first-child]:basis-48"
          label={middleClickLabel}
          description={middleClickDescription}
          control={
            <SettingsSegmentedControl<TerminalLinkClickBehavior>
              value={settings.terminalUrlMiddleClickBehavior ?? 'open'}
              onChange={(value) => updateSettings({ terminalUrlMiddleClickBehavior: value })}
              ariaLabel={middleClickAriaLabel}
              size="sm"
              wrap
              options={[
                { value: 'actions', label: actionsLabel },
                { value: 'open', label: openLinkLabel },
                { value: 'none', label: defaultBehaviorLabel }
              ]}
            />
          }
        />
      </SettingsGroup>
    </SearchableSetting>
  )
}
