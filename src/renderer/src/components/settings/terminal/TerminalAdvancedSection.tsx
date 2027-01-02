import { TerminalLimitSetting } from './session-management/TerminalLimitSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  TERMINAL_DEFAULT_WORD_SEPARATOR,
  formatTerminalWordSeparatorForEditing,
  parseTerminalWordSeparatorDraft
} from '#shared/terminal/input/terminal-word-separator'
import {
  DESKTOP_TERMINAL_SCROLLBACK_ROWS_MAX,
  DESKTOP_TERMINAL_SCROLLBACK_ROWS_MIN,
  normalizeDesktopTerminalScrollbackRows,
  DESKTOP_TERMINAL_SCROLLBACK_ROW_PRESETS as SCROLLBACK_PRESETS_ROWS
} from '#shared/terminal/replay/terminal-scrollback-policy'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import { getTerminalWindowsPowershellImplementationSearchEntry } from './platform/terminal-windows-search'
import { TerminalMacKeyboardSection } from './platform/TerminalMacKeyboardSection'
import { TerminalShellHistorySetting } from './TerminalShellHistorySetting'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useResetUndo } from '@/components/settings/form-controls/reset-undo'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useSaveNumberBeforeWindowClose } from '../form-controls/use-save-number-before-window-close'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'

type TerminalAdvancedSectionProps = {
  hostScope?: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  scrollbackMode: 'preset' | 'custom'
  setScrollbackMode: (mode: 'preset' | 'custom') => void
  searchQuery: string
  showWindowsPowerShellImplementation: boolean
  pwshAvailable?: boolean
  isMac: boolean
}

function formatScrollbackRowsLabel(rows: number): string {
  return rows % 1_000 === 0 ? `${rows / 1_000}k` : String(rows)
}

function toWordSeparatorSetting(draft: string): string | undefined {
  const parsed = parseTerminalWordSeparatorDraft(draft)
  return parsed && parsed !== TERMINAL_DEFAULT_WORD_SEPARATOR ? parsed : undefined
}

export function TerminalAdvancedSection({
  hostScope,
  settings,
  updateSettings,
  scrollbackMode,
  setScrollbackMode,
  searchQuery,
  showWindowsPowerShellImplementation,
  pwshAvailable,
  isMac
}: TerminalAdvancedSectionProps): React.JSX.Element {
  const t = useTranslate()
  const windowsPowerShellEntries = getTerminalWindowsPowershellImplementationSearchEntry()
  const scrollbackRows = normalizeDesktopTerminalScrollbackRows(settings.terminalScrollbackRows)
  const [scrollbackRowsDraft, setScrollbackRowsDraft] = useState(String(scrollbackRows))
  const [prevScrollbackRows, setPrevScrollbackRows] = useState(scrollbackRows)
  if (scrollbackRows !== prevScrollbackRows) {
    // Adopt external settings changes without replacing drafts during active edits.
    setPrevScrollbackRows(scrollbackRows)
    if (scrollbackMode !== 'custom' || scrollbackRowsDraft === String(prevScrollbackRows)) {
      setScrollbackRowsDraft(String(scrollbackRows))
    }
  }
  const isPreset = SCROLLBACK_PRESETS_ROWS.includes(
    scrollbackRows as (typeof SCROLLBACK_PRESETS_ROWS)[number]
  )
  const scrollbackLabel = t('auto.components.settings.TerminalPane.143ca8e340', 'Scrollback rows')
  const scrollbackToggleValue =
    scrollbackMode === 'custom' ? 'custom' : isPreset ? `${scrollbackRows}` : 'custom'
  const wordSeparator = settings.terminalWordSeparator
  const [wordSeparatorDraft, setWordSeparatorDraft] = useState(() =>
    formatTerminalWordSeparatorForEditing(wordSeparator ?? TERMINAL_DEFAULT_WORD_SEPARATOR)
  )
  const [prevWordSeparator, setPrevWordSeparator] = useState(wordSeparator)
  if (wordSeparator !== prevWordSeparator) {
    setPrevWordSeparator(wordSeparator)
    // Why: an emptied field stays empty while editing instead of snapping back to the default.
    if (wordSeparator !== toWordSeparatorSetting(wordSeparatorDraft)) {
      setWordSeparatorDraft(
        formatTerminalWordSeparatorForEditing(wordSeparator ?? TERMINAL_DEFAULT_WORD_SEPARATOR)
      )
    }
  }
  const commitWordSeparatorDraft = (draft: string): void => {
    setWordSeparatorDraft(draft)
    updateSettings({ terminalWordSeparator: toWordSeparatorSetting(draft) })
  }
  const wordSeparatorsLabel = t(
    'auto.components.settings.TerminalPane.8abcfcf8d3',
    'Word separators'
  )
  const offerWordSeparatorUndo = useResetUndo({
    label: wordSeparatorsLabel,
    atDefault: wordSeparatorDraft === TERMINAL_DEFAULT_WORD_SEPARATOR
  })
  const powerShellImplementation = settings.terminalWindowsPowerShellImplementation ?? 'auto'
  const commitScrollbackRowsDraft = (): void | Promise<void> => {
    const trimmed = scrollbackRowsDraft.trim()
    const value = Number(trimmed)
    if (trimmed === '' || !Number.isFinite(value)) {
      setScrollbackRowsDraft(String(scrollbackRows))
      return
    }

    const next = normalizeDesktopTerminalScrollbackRows(value)
    setScrollbackRowsDraft(String(next))
    return updateSettings({ terminalScrollbackRows: next })
  }
  useSaveNumberBeforeWindowClose({
    // A preset hides the field but keeps its draft, which must not replace the preset.
    draft: scrollbackMode === 'custom' ? scrollbackRowsDraft : '',
    value: scrollbackRows,
    min: DESKTOP_TERMINAL_SCROLLBACK_ROWS_MIN,
    max: DESKTOP_TERMINAL_SCROLLBACK_ROWS_MAX,
    commit: commitScrollbackRowsDraft
  })

  return (
    <SettingsGroup
      key="advanced"
      title={t('auto.components.settings.TerminalPane.5e5f06c82c', 'Advanced')}
      description={t(
        'auto.components.settings.TerminalPane.267d020745',
        'Scrollback, word boundaries, and platform-specific terminal behaviors.'
      )}
    >
      <SearchableSetting
        title={scrollbackLabel}
        description={t(
          'auto.components.settings.TerminalPane.c3810b2b42',
          'Retained desktop terminal rows.'
        )}
        keywords={searchKeywords(
          [
            ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
            ['auto.components.settings.terminal.search.cde233f5da', 'scrollback'],
            ['auto.components.settings.terminal.search.rows', 'rows'],
            ['auto.components.settings.terminal.search.fffdff40a7', 'buffer'],
            ['auto.components.settings.terminal.search.56fff3d113', 'memory']
          ],
          t
        )}
      >
        <SettingsRow
          alignTop={scrollbackMode === 'custom'}
          label={scrollbackLabel}
          description={t(
            'auto.components.settings.TerminalPane.81d86b2dd2',
            'Retained desktop terminal rows for new and open panes.'
          )}
          control={
            <div className="flex min-w-0 max-w-full flex-col items-start gap-2">
              <SettingsSegmentedControl
                size="sm"
                ariaLabel={scrollbackLabel}
                value={scrollbackToggleValue}
                onChange={(value) => {
                  if (value === 'custom') {
                    setScrollbackMode('custom')
                    return
                  }
                  setScrollbackMode('preset')
                  updateSettings({
                    terminalScrollbackRows: normalizeDesktopTerminalScrollbackRows(Number(value))
                  })
                }}
                options={[
                  ...SCROLLBACK_PRESETS_ROWS.map((preset) => ({
                    value: String(preset),
                    label: formatScrollbackRowsLabel(preset),
                    ariaLabel: t(
                      'auto.components.settings.TerminalPane.5336c096af',
                      '{{value0}} rows',
                      { value0: preset }
                    )
                  })),
                  {
                    value: 'custom',
                    label: t('auto.components.settings.TerminalPane.907b0b9d3e', 'Custom')
                  }
                ]}
              />
              {scrollbackMode === 'custom' ? (
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    aria-label={scrollbackLabel}
                    min={DESKTOP_TERMINAL_SCROLLBACK_ROWS_MIN}
                    max={DESKTOP_TERMINAL_SCROLLBACK_ROWS_MAX}
                    step={100}
                    value={scrollbackRowsDraft}
                    onChange={(e) => setScrollbackRowsDraft(e.target.value)}
                    onBlur={(e) =>
                      runOnFieldLeave(e.currentTarget, () => void commitScrollbackRowsDraft())
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void commitScrollbackRowsDraft()
                      }
                      if (e.key === 'Escape' && scrollbackRowsDraft !== String(scrollbackRows)) {
                        e.preventDefault()
                        setScrollbackRowsDraft(String(scrollbackRows))
                      }
                    }}
                    className="number-input-clean w-24 tabular-nums"
                  />
                  <span className="text-xs text-muted-foreground">
                    {t('auto.components.settings.TerminalPane.12e06178fa', 'rows')}
                  </span>
                </div>
              ) : null}
            </div>
          }
        />
      </SearchableSetting>

      {hostScope ? <TerminalLimitSetting scope={hostScope} /> : null}

      <SearchableSetting
        title={wordSeparatorsLabel}
        description={t(
          'settings.terminal.wordSeparators.description',
          'These characters, including spaces, separate words when you double-click.'
        )}
        keywords={searchKeywords(
          [
            ['auto.components.settings.terminal.search.7286cd2566', 'word'],
            ['auto.components.settings.terminal.search.d4aeafac10', 'separator'],
            ['auto.components.settings.terminal.search.4ed3e239a8', 'boundary'],
            ['auto.components.settings.terminal.search.d2a366c7f9', 'double-click'],
            ['auto.components.settings.terminal.search.affb14efd4', 'selection']
          ],
          t
        )}
      >
        <SettingsRow
          label={wordSeparatorsLabel}
          description={t(
            'settings.terminal.wordSeparators.description',
            'These characters, including spaces, separate words when you double-click.'
          )}
          control={
            <div className="flex w-56 flex-col items-end gap-1">
              <div className="flex w-full items-center gap-1">
                <Input
                  aria-label={wordSeparatorsLabel}
                  value={wordSeparatorDraft}
                  onChange={(e) => commitWordSeparatorDraft(e.target.value)}
                  variant="code"
                  spellCheck={false}
                  className="min-w-0 flex-1"
                />
                {wordSeparatorDraft !== TERMINAL_DEFAULT_WORD_SEPARATOR ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      commitWordSeparatorDraft(TERMINAL_DEFAULT_WORD_SEPARATOR)
                      if (wordSeparatorDraft) {
                        offerWordSeparatorUndo(() => commitWordSeparatorDraft(wordSeparatorDraft))
                      }
                    }}
                  >
                    {t('auto.components.settings.AgentsPane.5200dac9da', 'Reset')}
                  </Button>
                ) : null}
              </div>
              {wordSeparatorDraft && !wordSeparatorDraft.includes(' ') ? (
                <p className="text-xs text-status-warning-text">
                  {t(
                    'settings.terminal.wordSeparators.noSpaceHint',
                    'No space included — double-click will select across spaces.'
                  )}
                </p>
              ) : null}
            </div>
          }
        />
      </SearchableSetting>

      {hostScope && !isWebClientLocation() ? (
        <TerminalShellHistorySetting
          key={hostScope.target.kind === 'environment' ? hostScope.target.environmentId : 'local'}
          hostScope={hostScope}
          settings={settings}
        />
      ) : null}

      {showWindowsPowerShellImplementation &&
      matchesSettingsSearch(searchQuery, windowsPowerShellEntries) ? (
        <SearchableSetting
          title={t('auto.components.settings.TerminalPane.1be0263c55', 'PowerShell version')}
          description={t(
            'auto.components.settings.TerminalPane.3d88af864d',
            'Choose Windows PowerShell or PowerShell 7+ for new PowerShell panes.'
          )}
          keywords={windowsPowerShellEntries[0]?.keywords}
        >
          <SettingsRow
            alignTop
            setting="terminalWindowsPowerShellImplementation"
            label={t('auto.components.settings.TerminalPane.1be0263c55', 'PowerShell version')}
            description={
              pwshAvailable ? (
                t(
                  'auto.components.settings.TerminalPane.5ed5c95344',
                  'Choose between Windows PowerShell and PowerShell 7+ for new terminal panes.'
                )
              ) : (
                <>
                  {t(
                    'auto.components.settings.TerminalPane.a016ffbeed',
                    'Auto uses PowerShell 7+ if installed, otherwise Windows PowerShell.'
                  )}{' '}
                  <a
                    href="https://github.com/PowerShell/PowerShell/releases/latest"
                    target="_blank"
                    onClick={openAppHttpLinkFromAnchor}
                    rel="noopener noreferrer"
                    className="underline hover:text-foreground"
                  >
                    {t(
                      'auto.components.settings.TerminalPane.822f62ddcd',
                      'Download PowerShell 7+'
                    )}
                  </a>
                  .
                </>
              )
            }
            control={
              <SettingsSegmentedControl
                ariaLabel={t(
                  'auto.components.settings.TerminalPane.1be0263c55',
                  'PowerShell version'
                )}
                value={powerShellImplementation}
                onChange={(value) =>
                  updateSettings({ terminalWindowsPowerShellImplementation: value })
                }
                options={[
                  {
                    value: 'auto',
                    label: t('auto.components.settings.TerminalPane.43c2ff7b0e', 'Auto')
                  },
                  {
                    value: 'powershell.exe',
                    label: t(
                      'auto.components.settings.TerminalPane.d26174e1dd',
                      'Windows PowerShell'
                    )
                  },
                  {
                    value: 'pwsh.exe',
                    label: t('auto.components.settings.TerminalPane.96be03b8eb', 'PowerShell 7+'),
                    disabled: !pwshAvailable
                  }
                ]}
              />
            }
          />
        </SearchableSetting>
      ) : null}

      {isMac ? (
        <TerminalMacKeyboardSection settings={settings} updateSettings={updateSettings} />
      ) : null}
    </SettingsGroup>
  )
}
