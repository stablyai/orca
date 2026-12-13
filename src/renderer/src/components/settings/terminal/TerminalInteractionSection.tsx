import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { RotateCcw } from 'lucide-react'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { ScrollSpeedSlider } from './TerminalScrollSpeedSlider'
import { TerminalPredictiveEchoSetting } from './TerminalPredictiveEchoSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import {
  getTerminalScrollbarSearchEntries,
  getTerminalScrollOnUserInputSearchEntry
} from './appearance/terminal-pane-appearance-search'
import { getTerminalRightClickToPasteSearchEntry } from './platform/terminal-windows-search'
import { getTerminalClipboardSearchEntries } from './terminal-clipboard-search'
import { OSC52_CLIPBOARD_SETTING_ID } from '../../terminal-pane/clipboard/osc52-clipboard-setting-anchor'
import { isMacPlatform } from '../../terminal-pane/links/terminal-link-open-hints'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_TERMINAL_FAST_SCROLL_SENSITIVITY,
  DEFAULT_TERMINAL_SCROLL_SENSITIVITY,
  normalizeTerminalFastScrollSensitivity,
  normalizeTerminalScrollSensitivity,
  resolveTerminalScrollOnUserInput
} from '@/lib/pane-manager/pane-terminal-options'
import {
  TERMINAL_TUI_MOUSE_WHEEL_MULTIPLIER,
  normalizeTerminalTuiMouseWheelMultiplier
} from '@/lib/pane-manager/terminal-input/pane-terminal-tui-wheel-reports'
import {
  MAX_TERMINAL_SCROLLBAR_WIDTH,
  MIN_TERMINAL_SCROLLBAR_WIDTH,
  normalizeTerminalScrollbarWidth
} from '../../../../../shared/terminal/appearance/terminal-scroll-settings'
import { SettingsGroup } from '../section-layout/SettingsGroup'

type TerminalInteractionSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  searchQuery: string
}

export function TerminalInteractionSection({
  settings,
  updateSettings,
  searchQuery
}: TerminalInteractionSectionProps): React.JSX.Element {
  const t = useTranslate()
  const { alwaysVisible: scrollbarAlwaysVisibleEntry, width: scrollbarWidthEntry } =
    getTerminalScrollbarSearchEntries()
  const rightClickToPasteEntries = getTerminalRightClickToPasteSearchEntry()
  const [copyOnSelectEntry, osc52Entry, trimGutterEntry] = getTerminalClipboardSearchEntries()
  // Context-menu escape always uses Control; call it Control-click on macOS and Ctrl+right-click elsewhere.
  const isMac = isMacPlatform()
  const rightClickPasteDescription = isMac
    ? t(
        'auto.components.settings.TerminalInteractionSection.567633ff50',
        'Right-click pastes the clipboard into the terminal. Control-click to open the context menu.'
      )
    : t(
        'auto.components.settings.TerminalPane.af0c3b6e39',
        'Right-click pastes the clipboard into the terminal. Use Ctrl+right-click to open the context menu.'
      )
  const rightClickPasteSwitchDescription = isMac
    ? t(
        'auto.components.settings.TerminalInteractionSection.c64497148a',
        'Right-click pastes the clipboard. Control-click opens the context menu.'
      )
    : t(
        'auto.components.settings.TerminalPane.16753eea48',
        'Right-click pastes the clipboard. Ctrl+right-click opens the context menu.'
      )
  return (
    <SettingsGroup
      key="pane-interaction"
      title={t('auto.components.settings.TerminalPane.82e19f00f0', 'Terminal interaction')}
      description={t(
        'auto.components.settings.TerminalPane.96fe15def8',
        'Scrolling, mouse, and clipboard behavior for terminal panes.'
      )}
    >
      <SearchableSetting
        title={t('auto.components.settings.TerminalPane.scrollSpeed.f7b030e015', 'Scroll speed')}
        description={t(
          'auto.components.settings.TerminalPane.scrollSpeed.description',
          'Tune normal terminal scrollback, fast modifier scrolling, and full-screen TUI wheel speed.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.39ea7c0d28', fallback: 'terminal' },
            { key: 'auto.components.settings.terminal.search.scroll', fallback: 'scroll' },
            { key: 'auto.components.settings.terminal.search.scrolling', fallback: 'scrolling' },
            { key: 'auto.components.settings.terminal.search.speed', fallback: 'speed' },
            { key: 'auto.components.settings.terminal.search.wheel', fallback: 'wheel' },
            { key: 'auto.components.settings.terminal.search.ea364ce6e4', fallback: 'mouse' },
            { key: 'auto.components.settings.terminal.search.trackpad', fallback: 'trackpad' },
            {
              key: 'auto.components.settings.terminal.search.tui',
              fallback: 'tui',
              aliases: ['opencode']
            },
            { key: 'components.settings.terminal.search.fastScroll', fallback: 'fast scroll' }
          ],
          t
        )}
      >
        <div className="space-y-3 py-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <Label>
                {t('auto.components.settings.TerminalPane.scrollSpeed.f7b030e015', 'Scroll speed')}
              </Label>
              <p className="max-w-xl text-xs text-muted-foreground">
                {t(
                  'auto.components.settings.TerminalPane.scrollSpeed.helper',
                  'Adjust how wheel input feels in scrollback and in mouse-aware terminal apps.'
                )}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() =>
                updateSettings({
                  terminalScrollSensitivity: DEFAULT_TERMINAL_SCROLL_SENSITIVITY,
                  terminalFastScrollSensitivity: DEFAULT_TERMINAL_FAST_SCROLL_SENSITIVITY,
                  terminalTuiScrollSensitivity: TERMINAL_TUI_MOUSE_WHEEL_MULTIPLIER
                })
              }
            >
              <RotateCcw className="size-3.5" />
              {t('auto.components.settings.TerminalPane.scrollSpeed.reset', 'Reset')}
            </Button>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <ScrollSpeedSlider
              label={t('auto.components.settings.TerminalPane.scrollSpeed.normal', 'Normal')}
              description={t(
                'auto.components.settings.TerminalPane.scrollSpeed.normalDescription',
                'Scrollback wheel multiplier.'
              )}
              value={normalizeTerminalScrollSensitivity(settings.terminalScrollSensitivity)}
              min={0.5}
              max={3}
              step={0.05}
              suffix="x"
              onChange={(value) =>
                updateSettings({
                  terminalScrollSensitivity: normalizeTerminalScrollSensitivity(value)
                })
              }
            />
            <ScrollSpeedSlider
              label={t('auto.components.settings.TerminalPane.scrollSpeed.fast', 'Fast')}
              description={t(
                'auto.components.settings.TerminalPane.scrollSpeed.fastDescription',
                'Extra multiplier while scrolling with a modifier key.'
              )}
              value={normalizeTerminalFastScrollSensitivity(settings.terminalFastScrollSensitivity)}
              min={1}
              max={10}
              step={0.5}
              suffix="x"
              onChange={(value) =>
                updateSettings({
                  terminalFastScrollSensitivity: normalizeTerminalFastScrollSensitivity(value)
                })
              }
            />
            <ScrollSpeedSlider
              label={t('auto.components.settings.TerminalPane.scrollSpeed.tui', 'TUI')}
              description={t(
                'auto.components.settings.TerminalPane.scrollSpeed.tuiDescription',
                'Discrete wheel reports for full-screen terminal apps.'
              )}
              value={normalizeTerminalTuiMouseWheelMultiplier(
                settings.terminalTuiScrollSensitivity
              )}
              min={1}
              max={10}
              step={1}
              suffix="x"
              onChange={(value) =>
                updateSettings({
                  terminalTuiScrollSensitivity: normalizeTerminalTuiMouseWheelMultiplier(value)
                })
              }
            />
          </div>
        </div>
      </SearchableSetting>

      <SearchableSetting {...getTerminalScrollOnUserInputSearchEntry()[0]}>
        <SettingsSwitchRow
          label={t(
            'components.settings.TerminalInteraction.4c690cdfc3',
            'Scroll to bottom on input'
          )}
          description={t(
            'components.settings.TerminalInteraction.scrollOnUserInputDescription',
            'Typing or pasting while scrolled up jumps to the latest output. Turn off to keep your place.'
          )}
          checked={resolveTerminalScrollOnUserInput(settings.terminalScrollOnUserInput)}
          onChange={() =>
            updateSettings({
              terminalScrollOnUserInput: !resolveTerminalScrollOnUserInput(
                settings.terminalScrollOnUserInput
              )
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting {...scrollbarAlwaysVisibleEntry}>
        <SettingsSwitchRow
          label={t(
            'components.settings.TerminalInteraction.scrollbarAlwaysVisible',
            'Always show scrollbar'
          )}
          description={t(
            'components.settings.TerminalInteraction.scrollbarAlwaysVisibleDescription',
            'Keep the terminal scrollbar visible instead of only while hovering or scrolling.'
          )}
          checked={settings.terminalScrollbarAlwaysVisible === true}
          onChange={() =>
            updateSettings({
              terminalScrollbarAlwaysVisible: settings.terminalScrollbarAlwaysVisible !== true
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting {...scrollbarWidthEntry}>
        <div className="py-3">
          <ScrollSpeedSlider
            label={t('components.settings.TerminalInteraction.scrollbarWidth', 'Scrollbar width')}
            description={t(
              'components.settings.TerminalInteraction.scrollbarWidthDescription',
              'Width of the terminal scrollbar in pixels. A wider bar is easier to see and drag.'
            )}
            value={normalizeTerminalScrollbarWidth(settings.terminalScrollbarWidth)}
            min={MIN_TERMINAL_SCROLLBAR_WIDTH}
            max={MAX_TERMINAL_SCROLLBAR_WIDTH}
            step={1}
            suffix="px"
            onChange={(value) =>
              updateSettings({ terminalScrollbarWidth: normalizeTerminalScrollbarWidth(value) })
            }
          />
        </div>
      </SearchableSetting>

      {matchesSettingsSearch(searchQuery, rightClickToPasteEntries) ? (
        <SearchableSetting
          title={t('auto.components.settings.TerminalPane.9c178cf8aa', 'Right-click to paste')}
          description={rightClickPasteDescription}
          keywords={rightClickToPasteEntries[0]?.keywords}
        >
          <SettingsSwitchRow
            label={t('auto.components.settings.TerminalPane.9c178cf8aa', 'Right-click to paste')}
            description={rightClickPasteSwitchDescription}
            checked={settings.terminalRightClickToPaste}
            onChange={() =>
              updateSettings({
                terminalRightClickToPaste: !settings.terminalRightClickToPaste
              })
            }
          />
        </SearchableSetting>
      ) : null}

      <SearchableSetting
        title={t('auto.components.settings.TerminalPane.8c07bc4d7a', 'Focus follows mouse')}
        description={t(
          'auto.components.settings.TerminalPane.9129b7e805',
          'Hovering a terminal pane activates it without needing to click.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.f5d1e3d472', fallback: 'focus' },
            { key: 'auto.components.settings.terminal.search.b5116e7b12', fallback: 'follows' },
            { key: 'auto.components.settings.terminal.search.ea364ce6e4', fallback: 'mouse' },
            { key: 'auto.components.settings.terminal.search.d1fa00a9cb', fallback: 'hover' },
            {
              key: 'auto.components.settings.terminal.search.846a7a1204',
              fallback: 'pane',
              aliases: ['ghostty']
            },
            { key: 'auto.components.settings.terminal.search.f036794286', fallback: 'active' }
          ],
          t
        )}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.TerminalPane.8c07bc4d7a', 'Focus follows mouse')}
          description={t(
            'auto.components.settings.TerminalPane.9129b7e805',
            'Hovering a terminal pane activates it without needing to click.'
          )}
          checked={settings.terminalFocusFollowsMouse}
          onChange={() =>
            updateSettings({
              terminalFocusFollowsMouse: !settings.terminalFocusFollowsMouse
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.TerminalPane.8f3e7bc91f', 'Copy on select')}
        description={t(
          'components.settings.TerminalInteraction.copyOnSelectDescription',
          'Automatically copy text you select in a terminal or chat to the clipboard.'
        )}
        keywords={copyOnSelectEntry?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.TerminalPane.8f3e7bc91f', 'Copy on select')}
          description={t(
            'components.settings.TerminalInteraction.copyOnSelectDescription',
            'Automatically copy text you select in a terminal or chat to the clipboard.'
          )}
          checked={settings.terminalClipboardOnSelect}
          onChange={() =>
            updateSettings({
              terminalClipboardOnSelect: !settings.terminalClipboardOnSelect
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('components.settings.TerminalInteraction.4ed43d5060', 'Trim gutter on copy')}
        description={t(
          'components.settings.TerminalInteraction.copyTrimsGutterDescription',
          'Drop the left gutter agent output is painted behind, so copied text is not indented. Only the indent every selected line shares is removed.'
        )}
        keywords={trimGutterEntry?.keywords}
      >
        <SettingsSwitchRow
          label={t('components.settings.TerminalInteraction.4ed43d5060', 'Trim gutter on copy')}
          description={t(
            'components.settings.TerminalInteraction.copyTrimsGutterDescription',
            'Drop the left gutter agent output is painted behind, so copied text is not indented. Only the indent every selected line shares is removed.'
          )}
          checked={settings.terminalCopyTrimsGutter}
          onChange={() =>
            updateSettings({
              terminalCopyTrimsGutter: !settings.terminalCopyTrimsGutter
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        id={OSC52_CLIPBOARD_SETTING_ID}
        title={t(
          'auto.components.settings.TerminalPane.d54811df09',
          'Allow TUI clipboard writes (OSC 52)'
        )}
        description={t(
          'auto.components.settings.TerminalPane.69c64a479c',
          'Let Zellij, tmux, Neovim, fzf, and Grok copy to the system clipboard over the PTY (including over SSH).'
        )}
        keywords={osc52Entry?.keywords}
      >
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.TerminalPane.d54811df09',
            'Allow TUI clipboard writes (OSC 52)'
          )}
          description={t(
            'auto.components.settings.TerminalPane.6e6480a7df',
            'Let programs in the terminal (Zellij, tmux, Neovim, fzf, Grok, SSH) copy to your system clipboard.'
          )}
          checked={settings.terminalAllowOsc52Clipboard}
          onChange={() =>
            updateSettings({
              terminalAllowOsc52Clipboard: !settings.terminalAllowOsc52Clipboard
            })
          }
        />
      </SearchableSetting>

      <TerminalPredictiveEchoSetting settings={settings} updateSettings={updateSettings} />
    </SettingsGroup>
  )
}
