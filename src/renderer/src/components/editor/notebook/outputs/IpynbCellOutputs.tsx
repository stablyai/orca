import { cn } from '@/lib/class-names'
import '@/lib/terminal/appearance/terminal-theme'
import { getTheme } from '@/lib/terminal/appearance/terminal-themes-data'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../../shared/terminal-themes/terminal-theme-selection'
import { IpynbMarkdownCell } from '../cells/IpynbCellEditor'
import { IpynbHtmlOutput } from './IpynbHtmlOutput'
import {
  ipynbImageDataUri,
  ipynbMimeValueText,
  ipynbOutputItemText,
  isRenderableMime
} from './ipynb-mime-value'
import { parseAnsiSegments } from './ipynb-ansi'
import type { AnsiColor } from './ipynb-ansi'
import { renderIpynbLatexHtml } from './ipynb-latex'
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
        loading="lazy"
        decoding="async"
        className="mx-3 max-h-[520px] max-w-full self-start object-contain"
      />
    ) : null
  }
  if (item.mime === 'text/latex') {
    const source = ipynbMimeValueText(item.value)
    const html = renderIpynbLatexHtml(source)
    return html ? (
      <div
        className="overflow-x-auto px-3 py-1 text-foreground scrollbar-editor"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    ) : (
      <TextOutput text={source} />
    )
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
  // Items arrive richest-first; like Jupyter, show only the best representation.
  const item = output.items.find((candidate) => isRenderableMime(candidate.mime))
  return item ? <DisplayItem item={item} /> : null
}

export function IpynbCellOutputs({ cell }: { cell: IpynbCell }): React.JSX.Element | null {
  if (cell.outputs.length === 0) {
    return null
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 pt-2">
      {cell.outputs.map((output, index) => (
        // Scoping by run means a re-execution remounts outputs instead of reusing stale frames.
        <Output key={`${cell.executionCount}:${index}`} output={output} />
      ))}
    </div>
  )
}
