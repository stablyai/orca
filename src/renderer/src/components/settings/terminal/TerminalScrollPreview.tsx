import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import '@/components/terminal-pane/terminal-styles'
import { useTranslate } from '@/i18n/use-translate'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { resolveEffectiveTerminalAppearance } from '@/lib/terminal/appearance/terminal-theme'
import {
  buildDefaultTerminalOptions,
  normalizeTerminalFastScrollSensitivity,
  normalizeTerminalScrollSensitivity
} from '@/lib/pane-manager/pane-terminal-options'
import {
  createTerminalTuiMouseWheelDistanceState,
  normalizeTerminalTuiMouseWheelMultiplier,
  resolveTerminalTuiMouseWheelReportCount,
  resolveTerminalWheelDirection
} from '@/lib/pane-manager/terminal-input/pane-terminal-tui-wheel-reports'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

const ROWS = 6
const BUFFER_SIZE = 240
const sample = Array.from(
  { length: BUFFER_SIZE },
  (_, index) =>
    `\x1b[36m${String(index + 1).padStart(3, '0')}\x1b[0m  src/components/Panel${index + 1}.tsx`
).join('\r\n')

export function TerminalScrollPreview({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const host = useRef<HTMLDivElement>(null)
  const instance = useRef<Terminal | null>(null)
  const [tui, setTui] = useState(false)
  const dark = useSystemPrefersDark()
  const forced = useForcedColorsPalette()
  const normal = normalizeTerminalScrollSensitivity(settings.terminalScrollSensitivity)
  const fast = normalizeTerminalFastScrollSensitivity(settings.terminalFastScrollSensitivity)
  const multiplier = normalizeTerminalTuiMouseWheelMultiplier(settings.terminalTuiScrollSensitivity)

  useEffect(() => {
    const element = host.current
    if (!element) {
      return
    }
    const terminal = new Terminal({
      ...buildDefaultTerminalOptions(),
      disableStdin: true,
      cursorBlink: false,
      cursorInactiveStyle: 'none',
      rows: ROWS,
      cols: 42,
      scrollback: BUFFER_SIZE
    })
    instance.current = terminal
    terminal.open(element)
    if (terminal.textarea) {
      terminal.textarea.tabIndex = -1
    }
    terminal.write(`\x1b[?25l${sample}`, () => {
      if (instance.current === terminal) {
        terminal.scrollToLine(100)
      }
    })
    return () => {
      instance.current = null
      terminal.dispose()
    }
  }, [])

  useEffect(() => {
    const terminal = instance.current
    if (terminal) {
      terminal.options.theme =
        resolveEffectiveTerminalAppearance(settings, dark, forced).theme ?? undefined
      terminal.options.scrollSensitivity = normal
      terminal.options.fastScrollSensitivity = fast
    }
  }, [settings, dark, forced, normal, fast])

  useEffect(() => {
    const terminal = instance.current
    const element = host.current
    if (!terminal || !element || !tui) {
      return
    }
    // Model one line per TUI wheel report. Normal and fast scrolling stay in xterm's viewport.
    const distance = createTerminalTuiMouseWheelDistanceState()
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY === 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const cellHeight = terminal.element?.querySelector('.xterm-screen')?.clientHeight
      const lines = resolveTerminalTuiMouseWheelReportCount(event, multiplier, distance, {
        rows: ROWS,
        cellHeight: cellHeight ? cellHeight / ROWS : undefined
      })
      terminal.scrollLines(resolveTerminalWheelDirection(event) * lines)
    }
    element.addEventListener('wheel', onWheel, { passive: false, capture: true })
    return () => element.removeEventListener('wheel', onWheel, true)
  }, [tui, multiplier])

  const label = t(
    'settings.terminalScrollPreview',
    'Scroll here to preview. Hold Alt or Option for fast scrolling.'
  )
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {tui
            ? t(
                'auto.components.settings.TerminalPane.scrollSpeed.tuiDescription',
                'Discrete wheel reports for full-screen terminal apps.'
              )
            : label}
        </p>
        <SettingsSegmentedControl
          ariaLabel={label}
          value={tui ? 'tui' : 'normal'}
          onChange={(value) => setTui(value === 'tui')}
          options={[
            {
              value: 'normal',
              label: t('auto.components.settings.TerminalPane.scrollSpeed.normal', 'Normal')
            },
            {
              value: 'tui',
              label: t('auto.components.settings.TerminalPane.scrollSpeed.tui', 'TUI')
            }
          ]}
        />
      </div>
      <div
        className="overflow-hidden rounded-md border border-border"
        ref={host}
        aria-hidden="true"
      />
    </div>
  )
}
