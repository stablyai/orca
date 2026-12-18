// ANSI-styled terminal text (SGR colours) on the chat surface, coloured from Orca's default terminal palettes.
import { memo, useMemo } from 'react'
import type { ITheme } from '@xterm/xterm'
import '@/lib/terminal/appearance/terminal-theme'
import { getTheme } from '@/lib/terminal/appearance/terminal-themes-data'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { parseAnsiSegments, type AnsiColor } from '@/components/editor/notebook/outputs/ipynb-ansi'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../shared/terminal-themes/terminal-theme-selection'
import { settleCarriageSegments } from './tsp-carriage-controls'

const ANSI_PALETTE_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
] as const satisfies readonly (keyof ITheme)[]

const ANSI_PALETTES = {
  dark: ANSI_PALETTE_KEYS.map((key) => getTheme(DEFAULT_TERMINAL_THEME_DARK)?.[key]),
  light: ANSI_PALETTE_KEYS.map((key) => getTheme(DEFAULT_TERMINAL_THEME_LIGHT)?.[key])
}

export const TspAnsiText = memo(function TspAnsiText({
  text
}: {
  text: string
}): React.JSX.Element {
  const palette = ANSI_PALETTES[useDocumentDarkTheme() ? 'dark' : 'light']
  const segments = useMemo(() => settleCarriageSegments(parseAnsiSegments(text)), [text])
  const resolve = (color: AnsiColor | undefined): string | undefined =>
    typeof color === 'number' ? palette[color] : color
  return (
    <>
      {segments.map((segment, index) =>
        segment.fg === undefined &&
        segment.bg === undefined &&
        !segment.bold &&
        !segment.italic &&
        !segment.underline ? (
          segment.text
        ) : (
          <span
            key={index}
            style={{
              color: resolve(segment.fg),
              backgroundColor: resolve(segment.bg),
              fontWeight: segment.bold ? 600 : undefined,
              fontStyle: segment.italic ? 'italic' : undefined,
              textDecoration: segment.underline ? 'underline' : undefined
            }}
          >
            {segment.text}
          </span>
        )
      )}
    </>
  )
})
