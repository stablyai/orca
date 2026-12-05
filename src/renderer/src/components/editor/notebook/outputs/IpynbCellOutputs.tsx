import { cn } from '@/lib/class-names'
import { useTranslation } from 'react-i18next'
import { useTranslate } from '@/i18n/use-translate'
import '@/lib/terminal/appearance/terminal-theme'
import { getTheme } from '@/lib/terminal/appearance/terminal-themes-data'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../../shared/terminal-themes/terminal-theme-selection'
import { IpynbMarkdownCell } from '../cells/IpynbCellEditor'
import { IpynbHtmlOutput } from './IpynbHtmlOutput'
import { drawnOutputItem } from './ipynb-output-draw-budget'
import { ipynbImageDataUri, ipynbMimeValueText, ipynbOutputItemText } from './ipynb-mime-value'
import { parseAnsiSegments } from './ipynb-ansi'
import type { AnsiColor } from './ipynb-ansi'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import type { ITheme } from '@xterm/xterm'
import type { IpynbCell, IpynbOutput, IpynbOutputItem } from '../document/ipynb-parse'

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

// Why: the default terminal themes already carry ANSI palettes tuned for Orca's dark and light surfaces.
const ANSI_PALETTES = {
  dark: ANSI_PALETTE_KEYS.map((key) => getTheme(DEFAULT_TERMINAL_THEME_DARK)?.[key]),
  light: ANSI_PALETTE_KEYS.map((key) => getTheme(DEFAULT_TERMINAL_THEME_LIGHT)?.[key])
}

function AnsiText({ text }: { text: string }): React.JSX.Element {
  const palette = ANSI_PALETTES[useDocumentDarkTheme() ? 'dark' : 'light']
  const resolve = (color: AnsiColor | undefined): string | undefined =>
    typeof color === 'number' ? palette[color] : color
  return (
    <>
      {parseAnsiSegments(text).map((segment, index) => (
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
      ))}
    </>
  )
}

function TextOutput({ text, error = false }: { text: string; error?: boolean }) {
  return (
    <pre
      className={cn(
        'max-h-[420px] overflow-auto whitespace-pre-wrap rounded-md px-3 py-2 font-mono text-xs leading-5 text-foreground scrollbar-editor',
        error && 'bg-destructive/10'
      )}
    >
      <AnsiText text={text} />
    </pre>
  )
}

function DisplayItem({ item }: { item: IpynbOutputItem }): React.JSX.Element | null {
  if (item.mime === 'text/html') {
    return <IpynbHtmlOutput html={ipynbMimeValueText(item.value)} />
  }
  if (item.mime.startsWith('image/')) {
    const uri = ipynbImageDataUri(item)
    return uri ? (
      <img
        src={uri}
        alt={item.mime}
        className="mx-3 max-h-[520px] max-w-full self-start object-contain"
      />
    ) : null
  }
  if (item.mime === 'text/markdown') {
    return <IpynbMarkdownCell source={ipynbMimeValueText(item.value)} />
  }
  return <TextOutput text={ipynbOutputItemText(item.mime, item.value)} />
}

function Output({ output }: { output: IpynbOutput }): React.JSX.Element | null {
  if (output.kind === 'stream') {
    return <TextOutput text={output.text} error={output.name === 'stderr'} />
  }
  if (output.kind === 'error') {
    // Jupyter tracebacks already end with "ename: evalue".
    return <TextOutput error text={output.traceback || `${output.name}: ${output.message}`} />
  }
  const item = drawnOutputItem(output)
  return item ? <DisplayItem item={item} /> : null
}

function HiddenOutputNotice(): React.JSX.Element {
  const t = useTranslate()
  // Why: memoized cell outputs skip parent re-renders, so subscribe to language changes here.
  useTranslation()
  return (
    <div className="px-3 py-2 text-xs text-muted-foreground">
      {t(
        'auto.components.editor.IpynbViewer.outputNotDrawn',
        "Output not shown: this notebook has too much output to draw. It's kept in the file."
      )}
    </div>
  )
}

export function IpynbCellOutputs({
  cell,
  hiddenOutputs
}: {
  cell: IpynbCell
  /** Outputs past the notebook's draw budget; they stay in the document and are saved. */
  hiddenOutputs?: ReadonlySet<IpynbOutput> | null
}): React.JSX.Element | null {
  if (cell.outputs.length === 0) {
    return null
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 pt-2">
      {cell.outputs.map((output, index) =>
        // Scoping by run means a re-execution remounts outputs instead of reusing stale frames.
        hiddenOutputs?.has(output) ? (
          <HiddenOutputNotice key={`${cell.executionCount}:${index}`} />
        ) : (
          <Output key={`${cell.executionCount}:${index}`} output={output} />
        )
      )}
    </div>
  )
}
