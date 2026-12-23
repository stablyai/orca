import { useMemo, type JSX } from 'react'
import {
  CHAT_DEMO_FILE,
  CHAT_DEMO_MODEL,
  getChatDemoCopy
} from '@/components/feature-tips/chat-ui-here-feature-tip-demo'
import { composeActiveTerminalTheme } from '@/components/terminal-pane/appearance/terminal-appearance'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { buildFontFamily } from '../../../../../shared/styles/monospace-font-family'
import {
  resolveEffectiveTerminalAppearance,
  terminalSettingsUnderForcedColors
} from '@/lib/terminal/appearance/terminal-theme'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { MiniWindow } from './ChatSurfacePreview'

export { ChatSurfacePreview } from './ChatSurfacePreview'

// Claude Code's pixel mascot, drawn in its own orange like the CLI does.
const MASCOT = ['.XXXXXXX.', '.X.XXX.X.', 'XXXXXXXXX', '.XXXXXXX.', '.X.X.X.X.']

function Mascot(): JSX.Element {
  return (
    <svg
      viewBox="0 0 9 5"
      width={27}
      height={15}
      shapeRendering="crispEdges"
      className="shrink-0 fill-[#d97757]"
    >
      {MASCOT.flatMap((row, y) =>
        Array.from(row).map((cell, x) =>
          cell === 'X' ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} /> : null
        )
      )}
    </svg>
  )
}

/** Claude Code's own interface, in the user's terminal theme and font. */
export function TerminalSurfacePreview({ settings }: { settings: GlobalSettings }): JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const copy = getChatDemoCopy(t, intlLocale)
  const systemPrefersDark = useSystemPrefersDark()
  const forcedColors = useForcedColorsPalette()
  const customThemes = JSON.stringify(settings.terminalCustomThemes)
  const pluginPalettes = JSON.stringify(settings.terminalPluginPalettes)
  const colorOverrides = JSON.stringify([
    settings.terminalColorOverrides,
    settings.terminalColorOverridesLight
  ])
  const theme = useMemo(
    () => {
      const appearance = resolveEffectiveTerminalAppearance(
        settings,
        systemPrefersDark,
        forcedColors
      )
      return composeActiveTerminalTheme(
        appearance.theme,
        terminalSettingsUnderForcedColors(settings, appearance)
      )
    },
    // Settings IPC returns fresh collections even when appearance values are unchanged.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [
      settings.theme,
      settings.terminalThemeDark,
      settings.terminalThemeLight,
      settings.terminalUseSeparateLightTheme,
      settings.terminalDividerColorDark,
      settings.terminalDividerColorLight,
      customThemes,
      pluginPalettes,
      colorOverrides,
      settings.terminalBackgroundOpacity,
      settings.terminalCursorOpacity,
      systemPrefersDark,
      forcedColors
    ]
  )
  const foreground = theme?.foreground ?? '#e6e6e6'
  const dim = { color: theme?.brightBlack ?? '#8b9099' }
  const reply = copy.reply.map((token) => token.text).join('')
  return (
    <MiniWindow title="Claude">
      <div
        className="flex min-h-0 flex-1 flex-col gap-2.5 px-3 pt-2.5 pb-3 text-[10px] leading-[15px] whitespace-nowrap"
        style={{
          background: theme?.background ?? '#23262b',
          color: foreground,
          fontFamily: buildFontFamily(settings.terminalFontFamily)
        }}
      >
        <div className="flex items-center gap-2.5">
          <Mascot />
          <div className="min-w-0">
            <div className="truncate font-bold">Claude Code</div>
            <div className="truncate" style={dim}>
              {CHAT_DEMO_MODEL} · ~/projects/acme-web
            </div>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="truncate" style={dim}>
            &gt; {copy.prompt}
          </div>
          <div className="flex items-baseline truncate">
            <TerminalDot color={theme?.green ?? '#4eba65'} />
            <b>Read</b>(src/{CHAT_DEMO_FILE})
          </div>
          <div className="truncate pl-[2ch]" style={dim}>
            ⎿ Read 84 lines
          </div>
          <div className="flex items-baseline">
            <TerminalDot color={foreground} />
            <span className="line-clamp-3 min-w-0 whitespace-normal">{reply}</span>
          </div>
        </div>
        <div
          className="flex h-[22px] shrink-0 items-center gap-[1ch] border-y"
          style={{ borderColor: `color-mix(in srgb, ${foreground} 30%, transparent)` }}
        >
          ❯<span className="inline-block h-3 w-1.5" style={{ background: foreground }} />
        </div>
      </div>
    </MiniWindow>
  )
}

// The CLI's ⏺ falls back to an emoji on some systems, so the dot is drawn, one cell wide.
function TerminalDot({ color }: { color: string }): JSX.Element {
  return (
    <span
      className="mr-[calc(1ch-1px)] ml-px inline-block size-1.5 shrink-0 self-center rounded-full"
      style={{ background: color }}
    />
  )
}
