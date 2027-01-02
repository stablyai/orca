import type { TerminalDocumentScope } from '../document-scope'
import { eventTargetInRoot } from '../document-host-seams'
import { notify } from '../host-bridge/host-notify'
import {
  buildMouseClickInput,
  getMouseTrackingMode,
  isClickMouseTrackingMode
} from './mouse-input-encoding'
import { oscLinkAtViewportPoint } from './osc-link-tap'
import { viewportToCell } from '../viewport/viewport-cell'
import type { ParsedFileLinkLocation } from '#shared/file-links/file-link-location'
import { NAMED_RELATIVE_FOLDER_PATTERN } from '#shared/terminal/links/terminal-file-link-detection-ranges'
import {
  findTerminalFileLinksAtBufferPosition,
  findTerminalHttpLinkAtBufferPosition,
  isDirectTerminalFileLinkGuess
} from '#shared/terminal/links/terminal-link-buffer-hit-testing'
import { terminalLogicalLinkHasOscLink } from '#shared/terminal/links/terminal-osc-link-cells'

// Release DOM focus inside this terminal document before native focuses the live TextInput.
export function blurActiveElementInDocument(scope: TerminalDocumentScope) {
  if (typeof document === 'undefined') {
    return
  }
  const active = document.activeElement
  if (
    active &&
    eventTargetInRoot(scope.root, active) &&
    'blur' in active &&
    typeof active.blur === 'function'
  ) {
    active.blur()
  }
}

// What the surface tap would have done if no file candidate resolved on the host.
export type TerminalFileTapFallback =
  | { readonly type: 'tap'; readonly guessOnly?: boolean }
  | { readonly type: 'click'; readonly bytes: string; readonly guessOnly?: boolean }
  | { readonly type: 'none'; readonly guessOnly: true }

function computeSurfaceTapFallback(
  scope: TerminalDocumentScope,
  originX: number,
  originY: number,
  focusKeyboard: boolean
): TerminalFileTapFallback | undefined {
  const clickInput = buildMouseClickInput(scope, originX, originY)
  if (clickInput) {
    return { type: 'click', bytes: clickInput }
  }
  if (
    focusKeyboard ||
    !isClickMouseTrackingMode(getMouseTrackingMode(scope)) ||
    !scope.mouseEncodingKnown
  ) {
    return { type: 'tap' }
  }
  return undefined
}

export function notifyTerminalSurfaceTap(
  scope: TerminalDocumentScope,
  originX: number,
  originY: number,
  focusKeyboard: boolean
) {
  resolveTerminalSurfaceTap(scope, originX, originY, focusKeyboard)?.()
}

// Resolve immediately so terminal output during the double-tap interval cannot change the target.
export function resolveTerminalSurfaceTap(
  scope: TerminalDocumentScope,
  originX: number,
  originY: number,
  focusKeyboard: boolean
) {
  const tappedOscLink = oscLinkAtViewportPoint(scope, originX, originY)
  if (tappedOscLink && tappedOscLink.kind === 'file') {
    return () => notify(scope, { type: 'terminal-file-tap', candidates: [tappedOscLink.fileTap] })
  }
  if (tappedOscLink && tappedOscLink.kind === 'url') {
    return () => notify(scope, { type: 'open-url', url: tappedOscLink.url })
  }
  const cell = viewportToCell(scope, originX, originY)
  const term = scope.term
  if (cell && term) {
    // Desktop's link detectors take 1-based cells and rebuild rows that wrap.
    const position = { x: cell.col + 1, y: cell.row + 1 }
    // xterm's circular buffer can return the first row when a detector reads past the last.
    const active = term.buffer.active
    const buffer = {
      getLine: (row: number) => (row >= 0 && row < active.length ? active.getLine(row) : undefined)
    }
    const url = findTerminalHttpLinkAtBufferPosition(buffer, position, term.cols)
    if (url) {
      return () => notify(scope, { type: 'open-url', url })
    }
    const readings = findTerminalFileLinksAtBufferPosition(buffer, position, term.cols)
    // Why: a terminal tap opens no folder, so asking the host would only delay or lose the tap. Absolute ones stay: a longer reading may be a file.
    const isNotRelativeFolder = ({ pathText }: ParsedFileLinkLocation): boolean =>
      !NAMED_RELATIVE_FOLDER_PATTERN.test(pathText)
    const links = readings.links.filter(isNotRelativeFolder)
    const guesses = readings.guesses.filter(isNotRelativeFolder)
    // Why: a tap decides now, so only a written path, an unspaced `$` path, or a trailing-prose file URI guess without an OSC 8 link makes it a file tap; prose beside a path stays keyboard focus.
    if (
      links.length > 0 ||
      guesses.some(
        (guess) =>
          isDirectTerminalFileLinkGuess(guess) &&
          !terminalLogicalLinkHasOscLink(
            buffer,
            guess.logicalLine,
            guess.startIndex,
            guess.endIndex
          )
      )
    ) {
      const candidates = uniqueFileTapCandidates([...links, ...guesses])
      const baseFallback = computeSurfaceTapFallback(scope, originX, originY, focusKeyboard)
      const fallback: TerminalFileTapFallback | undefined =
        links.length === 0
          ? baseFallback
            ? { ...baseFallback, guessOnly: true }
            : { type: 'none', guessOnly: true }
          : baseFallback
      return () => {
        if (fallback?.type === 'tap') {
          blurActiveElementInDocument(scope)
        }
        notify(
          scope,
          fallback
            ? { type: 'terminal-file-tap', candidates, fallback }
            : { type: 'terminal-file-tap', candidates }
        )
      }
    }
  }
  const fallback = computeSurfaceTapFallback(scope, originX, originY, focusKeyboard)
  if (fallback?.type === 'click') {
    // Flush pending live text before a click can move the TUI cursor; keep IME closed when the TUI consumes the tap.
    return () => notify(scope, { type: 'terminal-input', bytes: fallback.bytes, click: true })
  }
  // Fall back to native input focus when mouse tracking is inactive or unproven.
  if (fallback?.type === 'tap') {
    return () => {
      blurActiveElementInDocument(scope)
      notify(scope, { type: 'terminal-tap' })
    }
  }
}

// One reading per path, the first, as desktop's existence probes keep.
function uniqueFileTapCandidates(links: readonly ParsedFileLinkLocation[]) {
  const seen = new Set<string>()
  const candidates: ParsedFileLinkLocation[] = []
  for (const { pathText, line, column } of links) {
    if (!seen.has(pathText)) {
      seen.add(pathText)
      candidates.push({ pathText, line, column })
    }
  }
  return candidates
}
