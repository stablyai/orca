import { rangeForParsedLinkOnRow } from '../../../../../../shared/terminal/links/terminal-link-row-range'
import type { ILink, ILinkProvider, IViewportRange } from '@xterm/xterm'
import {
  buildTerminalHttpLogicalLines,
  hasHardWrappedRows
} from '../../../../../../shared/terminal/links/terminal-http-logical-lines'
import { extractTerminalHttpLinks } from '../../../../../../shared/terminal/links/terminal-http-url-extraction'
import type { TerminalLinkBuffer } from '../../../../../../shared/terminal/links/terminal-link-buffer'
import {
  buildWrappedLogicalLine,
  rangeForParsedFileLink
} from '../../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import { terminalLogicalLinkHasOscLink } from '../../../../../../shared/terminal/links/terminal-osc-link-cells'

const NESTED_PARENS = /\([^()]*\(/

export function createTerminalHttpLinkProvider(
  terminal: { buffer: { active: TerminalLinkBuffer } },
  handlers: Pick<ILink, 'activate' | 'leave'> & {
    hover?(event: MouseEvent, text: string, range: IViewportRange): void
  },
  includeHardWraps = true
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const buffer = terminal.buffer.active
      const nativeLine = includeHardWraps ? null : buildWrappedLogicalLine(buffer, bufferLineNumber)
      const logicalLines = includeHardWraps
        ? buildTerminalHttpLogicalLines(buffer, bufferLineNumber)
        : nativeLine
          ? [nativeLine]
          : []
      for (const logicalLine of logicalLines) {
        const hardWrapped = hasHardWrappedRows(logicalLine)
        // WebLinksAddon uses a flat regex. Only override its native links for nested groups.
        if (!hardWrapped && !NESTED_PARENS.test(logicalLine.text)) {
          continue
        }
        const links = extractTerminalHttpLinks(logicalLine.text).flatMap((parsed): ILink[] => {
          if (!hardWrapped && !NESTED_PARENS.test(parsed.url)) {
            return []
          }
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          if (
            !range ||
            (hardWrapped && range.start.y === range.end.y) ||
            bufferLineNumber < range.start.y ||
            bufferLineNumber > range.end.y ||
            terminalLogicalLinkHasOscLink(
              terminal.buffer.active,
              logicalLine,
              parsed.startIndex,
              parsed.endIndex
            )
          ) {
            return []
          }
          const rowRange = hardWrapped
            ? rangeForParsedLinkOnRow(
                logicalLine,
                parsed.startIndex,
                parsed.endIndex,
                bufferLineNumber
              )
            : range
          if (!rowRange) {
            return []
          }
          const link = {
            text: parsed.url,
            range: rowRange,
            activate: handlers.activate,
            hover: (event: MouseEvent, text: string) => handlers.hover?.(event, text, rowRange),
            leave: handlers.leave,
            isBufferValid: () =>
              logicalLine.rows.every((row) => {
                const line = terminal.buffer.active.getLine(row.y)
                return (
                  line?.length === row.lineLength &&
                  line.isWrapped === row.isWrapped &&
                  line.translateToString(false) === row.sourceText
                )
              }) &&
              !terminalLogicalLinkHasOscLink(
                terminal.buffer.active,
                logicalLine,
                parsed.startIndex,
                parsed.endIndex
              )
          }
          return [link]
        })
        if (links.length > 0) {
          callback(links)
          return
        }
      }
      callback(undefined)
    }
  }
}
