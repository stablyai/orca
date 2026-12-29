import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import { extractTerminalAppSchemeLinks } from '#shared/terminal/links/terminal-app-scheme-links'
import { terminalLogicalLinkHasOscLink } from '#shared/terminal/links/terminal-osc-link-cells'
import {
  buildWrappedLogicalLine,
  rangeForParsedFileLink
} from '#shared/terminal/links/wrapped-terminal-link-ranges'
import { isTerminalLinkDirectActivation } from './gestures/terminal-link-activation'
import { getTerminalExternalAppOpenHint } from './terminal-link-open-hints'

/** Plain-text links for the schemes in Settings; a modifier click asks main to open them, like OSC 8 app links. */
export function createTerminalAppSchemeLinkProvider(
  terminal: Pick<Terminal, 'buffer' | 'clearSelection'>,
  linkTooltip: HTMLElement,
  getAllowedSchemes: () => readonly string[] | undefined
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const open = window.api.shell.openExternalAppLink
      const allowedSchemes = getAllowedSchemes()
      const logicalLine =
        open && allowedSchemes?.length
          ? buildWrappedLogicalLine(terminal.buffer.active, bufferLineNumber)
          : null
      if (!open || !logicalLine) {
        callback(undefined)
        return
      }
      const links = extractTerminalAppSchemeLinks(logicalLine.text, allowedSchemes).flatMap(
        (parsed): ILink[] => {
          const range = rangeForParsedFileLink(logicalLine, parsed.startIndex, parsed.endIndex)
          // Why: an OSC 8 link over the same cells already owns the click.
          if (
            !range ||
            terminalLogicalLinkHasOscLink(
              terminal.buffer.active,
              logicalLine,
              parsed.startIndex,
              parsed.endIndex
            )
          ) {
            return []
          }
          return [
            {
              range,
              text: parsed.url,
              activate: (event) => {
                if (!isTerminalLinkDirectActivation(event)) {
                  return
                }
                event.preventDefault()
                terminal.clearSelection()
                void open(parsed.url)
              },
              hover: () => {
                linkTooltip.textContent = `${parsed.url} (${getTerminalExternalAppOpenHint()})`
                linkTooltip.style.display = ''
              },
              leave: () => {
                linkTooltip.style.display = 'none'
              }
            }
          ]
        }
      )
      callback(links.length > 0 ? links : undefined)
    }
  }
}
