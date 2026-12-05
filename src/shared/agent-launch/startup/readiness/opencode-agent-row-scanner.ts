import { createTerminalEscapeScanner } from '../../../terminal/protocol/escape/terminal-escape-scanner'

/** OpenCode drops Enter until its agent/model row loads. Detect · above bottom-left ╹ via alternate-screen cursor coordinates,
 * never names/colors: footer/tab separators are unrelated. OpenCode 2 paints corner before row; v1 paints row before corner within one synchronized frame.
 * Require row plus shown box cursor while bracketed paste is enabled. Leaving alternate screen/disabling paste revokes readiness.
 * A configured model may be missing from the catalog when the row first paints, so the TUI falls back to a recent
 * model; hold the row until it names the expected provider, then accept it after a bound. */

const AGENT_ROW_SEPARATOR = '\u00b7'
const BOX_BOTTOM_LEFT = '\u2579'
// Narrow panes and transparent themes omit the row; retain the earlier box signal after a grace.
export const OPENCODE_AGENT_ROW_GRACE_MS = 5_000
// Measured catalog phases on a fresh OpenCode 2 server: 0.87 s the built-in provider only, 1.41 s
// the configured provider too, 1.69 s the final list. Keep a margin for slow provider discovery.
export const OPENCODE_MODEL_ROW_WAIT_MS = 3_000
const MAX_ROW_TEXT_CHARS = 512

export type OpenCodeAgentRowScan = {
  /** The row exists, names the expected provider, and the box's cursor is shown: Enter will be taken. */
  ready: boolean
  /** Settle after this many ms without a stronger signal: the box grace before the row, or a row
   *  that still names another provider; null withdraws any armed grace. */
  readyAfterMs: number | null
}

export type OpenCodeAgentRowScannerOptions = {
  /** Provider display name or id the row must name before it counts as loaded. */
  expectedProvider?: string
  /** Upper bound on the provider wait; the row still settles at this point. */
  modelRowWaitMs?: number
}

function providerToken(value: string | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

export function createOpenCodeAgentRowScanner(options: OpenCodeAgentRowScannerOptions = {}): {
  observe: (data: string) => OpenCodeAgentRowScan
} {
  let altScreen = false
  // Once a full-screen app has left, a box cursor outside the alternate screen is the shell's.
  let leftAltScreen = false
  let bracketedPaste = false
  let boxCursorShown = false
  let row: number | null = null
  let boxBottomRow: number | null = null
  let rowPainted = false
  let firstRowPaintedAt: number | null = null
  let providerMatched = false
  // Separator rows seen in the open synchronized frame, for OpenCode 1's row-before-corner order.
  let framePendingRows = new Set<number>()
  // Text painted on each row, so the row can name the provider the catalog must offer.
  let rowText = new Map<number, string>()
  const expectedProvider = providerToken(options.expectedProvider)
  const modelRowWaitMs = options.modelRowWaitMs ?? OPENCODE_MODEL_ROW_WAIT_MS

  const resetLayout = (): void => {
    row = null
    boxBottomRow = null
    rowPainted = false
    firstRowPaintedAt = null
    framePendingRows = new Set()
    rowText = new Map()
  }

  const appendRowText = (text: string): void => {
    if (row === null || text.length === 0) {
      return
    }
    const current = rowText.get(row) ?? ''
    if (current.length >= MAX_ROW_TEXT_CHARS) {
      return
    }
    rowText.set(row, `${current}${text}`.slice(0, MAX_ROW_TEXT_CHARS))
  }

  const rowNamesExpectedProvider = (): boolean => {
    if (expectedProvider.length === 0 || providerMatched) {
      return true
    }
    if (boxBottomRow === null) {
      return false
    }
    const text = rowText.get(boxBottomRow - 1) ?? ''
    providerMatched = providerToken(text).includes(expectedProvider)
    return providerMatched
  }

  const onPrivateMode = (mode: string, set: boolean): void => {
    if (mode === '1049') {
      altScreen = set
      resetLayout()
      if (!set) {
        leftAltScreen = true
        boxCursorShown = false
      }
    } else if (mode === '2004') {
      bracketedPaste = set
      if (!set) {
        boxCursorShown = false
      }
    } else if (mode === '25' && set && bracketedPaste) {
      boxCursorShown = true
    } else if (mode === '2026') {
      framePendingRows = new Set()
    }
  }

  const onCsi = (privateMarker: string, params: string, final: string): void => {
    if (privateMarker === '?' && (final === 'h' || final === 'l')) {
      for (const mode of params.split(';')) {
        onPrivateMode(mode, final === 'h')
      }
    } else if (final === 'H' || final === 'f') {
      row = Math.max(1, Number(params.split(';')[0] || '1'))
    } else if (final === 'J' && params === '2') {
      boxBottomRow = null
      framePendingRows = new Set()
    }
  }

  const onText = (text: string): void => {
    if (!altScreen || row === null) {
      return
    }
    for (const char of text) {
      if (char === '\n') {
        row += 1
        continue
      }
      if (char === '\r') {
        continue
      }
      appendRowText(char)
      if (char === AGENT_ROW_SEPARATOR) {
        if (boxBottomRow === row + 1) {
          rowPainted = true
        } else {
          framePendingRows.add(row)
        }
      } else if (char === BOX_BOTTOM_LEFT) {
        boxBottomRow = row
        if (framePendingRows.has(row - 1)) {
          rowPainted = true
        }
      }
    }
  }

  const scanner = createTerminalEscapeScanner({ onCsi, onText })
  return {
    observe(data: string): OpenCodeAgentRowScan {
      scanner.observe(data)
      if (rowPainted && firstRowPaintedAt === null) {
        firstRowPaintedAt = Date.now()
      }
      // Leaving the alternate screen clears rowPainted, so it only holds while OpenCode is drawn.
      const boxGrace = boxCursorShown && !rowPainted && (altScreen || !leftAltScreen)
      const providerReady = !rowPainted || rowNamesExpectedProvider()
      const providerWait =
        rowPainted && boxCursorShown && !providerReady && firstRowPaintedAt !== null
          ? Math.max(0, firstRowPaintedAt + modelRowWaitMs - Date.now())
          : null
      return {
        ready: rowPainted && boxCursorShown && providerReady,
        readyAfterMs: providerWait ?? (boxGrace ? OPENCODE_AGENT_ROW_GRACE_MS : null)
      }
    }
  }
}
