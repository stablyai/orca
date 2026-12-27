import type { TerminalUrlHandlers } from './terminal-url-hover'
import { rangeForParsedLinkOnRow } from '../../../../../shared/terminal/links/terminal-link-row-range'
import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import {
  buildTerminalHttpLogicalLines,
  hasHardWrappedRows
} from '../../../../../shared/terminal/links/terminal-http-logical-lines'
import { extractTerminalHttpLinks } from '../../../../../shared/terminal/links/terminal-http-url-extraction'
import { rangeForParsedFileLink } from '../../../../../shared/terminal/links/wrapped-terminal-link-ranges'
import { terminalLogicalLinkHasOscLink } from '../../../../../shared/terminal/links/terminal-osc-link-cells'

export function createWrappedTerminalHttpLinkProvider(
  terminal: Pick<Terminal, 'buffer'>,
  handlers: Pick<ILink, 'activate' | 'leave'> & Pick<TerminalUrlHandlers, 'hover'>,
  { joinHardWraps = true }: { joinHardWraps?: boolean } = {}
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const links: ILink[] = []
      for (const logicalLine of buildTerminalHttpLogicalLines(
        terminal.buffer.active,
        bufferLineNumber
      )) {
        const hardWrapped = hasHardWrappedRows(logicalLine)
        // Why: of the soft rows, xterm's web-links addon only misses links that CJK prose cuts.
        if (hardWrapped ? !joinHardWraps || links.length > 0 : !/[^ -~]/.test(logicalLine.text)) {
          continue
        }
        for (const parsed of extractTerminalHttpLinks(logicalLine.text)) {
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          if (
            !range ||
            !(hardWrapped ? range.start.y !== range.end.y : parsed.cutFromProse) ||
            bufferLineNumber < range.start.y ||
            bufferLineNumber > range.end.y ||
            terminalLogicalLinkHasOscLink(
              terminal.buffer.active,
              logicalLine,
              parsed.startIndex,
              parsed.endIndex
            )
          ) {
            continue
          }
          const rowRange = rangeForParsedLinkOnRow(
            logicalLine,
            parsed.startIndex,
            parsed.endIndex,
            bufferLineNumber
          )
          if (!rowRange) {
            continue
          }
          const link = {
            text: parsed.url,
            range: hardWrapped ? rowRange : range,
            ...handlers,
            hover: (event: MouseEvent) => handlers.hover(event, parsed.url, range),
            getSiblingRanges: () =>
              logicalLine.rows.flatMap(({ y }) =>
                y + 1 === bufferLineNumber
                  ? []
                  : (rangeForParsedLinkOnRow(
                      logicalLine,
                      parsed.startIndex,
                      parsed.endIndex,
                      y + 1
                    ) ?? [])
              ),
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
          links.push(link)
        }
      }
      callback(links.length > 0 ? links : undefined)
    }
  }
}
