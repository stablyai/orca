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

// oxlint-disable-next-line no-control-regex -- matches the ESC byte that introduces SGR sequences.
const SGR_RE = /\u001b\[[0-9;:]*m/g

/** What a terminal would leave on screen: `\r` rewinds to the line start (colours set before it stay set), `\b` erases one cell. */
export function settleCarriageControls(text: string): string {
  if (!text.includes('\r') && !text.includes('\b')) {
    return text
  }
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line
      const cut = trimmed.lastIndexOf('\r') + 1
      const rewound = trimmed.slice(cut)
      const carried = trimmed.slice(0, cut).match(SGR_RE)?.join('') ?? ''
      let out = ''
      for (const char of rewound) {
        out = char === '\b' ? out.slice(0, -1) : out + char
      }
      return carried + out
    })
    .join('\n')
}

export const TspAnsiText = memo(function TspAnsiText({
  text
}: {
  text: string
}): React.JSX.Element {
  const palette = ANSI_PALETTES[useDocumentDarkTheme() ? 'dark' : 'light']
  const segments = useMemo(() => parseAnsiSegments(settleCarriageControls(text)), [text])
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
