import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { SettingsRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { useTranslate } from '@/i18n/use-translate'
import {
  clampTerminalFontSize,
  hasPendingTerminalFontSizeDraft,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  terminalFontSizeKeyAction
} from './terminal-font-size-edit'

export function TerminalFontSizeSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const fontSize = settings.terminalFontSize
  // Why a draft: typing 16 passes through 1, which is out of range and would snap the field back.
  // null means untouched, so the field follows outside changes and keeps imported sizes like 13.5.
  const [draft, setDraft] = useState<string | null>(null)
  const commitDraft = (): void => {
    if (draft === null) {
      return
    }
    const value = Number.parseInt(draft, 10)
    const next = Number.isNaN(value) ? fontSize : clampTerminalFontSize(value)
    if (next !== fontSize) {
      updateSettings({ terminalFontSize: next })
    }
    setDraft(null)
  }
  const fontSizeLabel = t(
    'auto.components.settings.TerminalFontSizeSetting.a653570abf',
    'Font size'
  )
  return (
    <SearchableSetting
      title={fontSizeLabel}
      description={t(
        'auto.components.settings.TerminalFontSizeSetting.0f4c92e595',
        'Default terminal font size for new panes and live updates.'
      )}
      keywords={searchKeywords(
        [
          ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
          ['auto.components.settings.terminal.search.103cdb862f', 'typography'],
          ['auto.components.settings.terminal.search.33031c1465', 'text size']
        ],
        t
      )}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={fontSizeLabel}
        control={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => {
                updateSettings({ terminalFontSize: clampTerminalFontSize(fontSize - 1) })
              }}
              disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
              aria-label={t('settings.terminal.fontSize.decrease', 'Decrease font size')}
            >
              <Minus className="size-3" />
            </Button>
            {/* Hide native spinners that overlap values and duplicate the custom steppers. */}
            <Input
              type="number"
              min={MIN_TERMINAL_FONT_SIZE}
              max={MAX_TERMINAL_FONT_SIZE}
              aria-label={fontSizeLabel}
              value={draft ?? fontSize}
              onChange={(e) => {
                setDraft(e.target.value)
                const value = Number.parseInt(e.target.value, 10)
                if (value === clampTerminalFontSize(value)) {
                  updateSettings({ terminalFontSize: value })
                }
              }}
              onBlur={commitDraft}
              onKeyDown={(e) => {
                const action = terminalFontSizeKeyAction(
                  e.key,
                  hasPendingTerminalFontSizeDraft(draft, fontSize)
                )
                if (action === 'commit') {
                  commitDraft()
                } else if (action === 'cancel') {
                  e.preventDefault()
                  e.stopPropagation()
                  setDraft(null)
                }
              }}
              className="number-input-clean w-14 text-center tabular-nums"
            />
            <Button
              variant="outline"
              size="icon-sm"
              onClick={() => {
                updateSettings({ terminalFontSize: clampTerminalFontSize(fontSize + 1) })
              }}
              disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
              aria-label={t('settings.terminal.fontSize.increase', 'Increase font size')}
            >
              <Plus className="size-3" />
            </Button>
            <span className="text-xs text-muted-foreground">
              {t('auto.components.settings.TerminalFontSizeSetting.9b5252c85a', 'px')}
            </span>
          </div>
        }
      />
    </SearchableSetting>
  )
}
