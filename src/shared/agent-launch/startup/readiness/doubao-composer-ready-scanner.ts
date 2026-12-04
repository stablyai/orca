import { createTerminalEscapeScanner } from '../../../terminal/protocol/escape/terminal-escape-scanner'

const PLACEHOLDER = /^❯ +Ask Doubao to do anything\s*$/
const DIVIDER = /^─{8,}\s*$/
const WORKSPACE_FOOTER = / · [^·]{1,48} · (?:[a-z]:[\\/]|\\\\|[~/])/i
// The plan shortcut keeps its width; truncate-end can cut the model before the first separator.
const CLIPPED_FOOTER = /^[\p{L}\d][^…]{0,128}…(?: +Ctrl\+P plan \d+\/\d+)?\s*$/u
const ACTIVITY =
  /esc to interrupt|^\s*(?:[⋄✧◇✦◈] )?(?:generating|responding|running tool|thinking|stopping|sending|loading|initializing)…/i

export function createDoubaoComposerReadyScanner(): { observe(data: string): { ready: boolean } } {
  // ConPTY repaints the footer by absolute row while the prompt and activity rows stay in place.
  const rows = new Map<number, string>()
  const activityRows = new Set<number>()
  let row = 1
  let column = 0
  let composerRow: number | null = null

  const paint = (line: string, complete = false): void => {
    if (!rows.has(row) && rows.size >= 128) {
      const oldest = rows.keys().next().value!
      rows.delete(oldest)
      activityRows.delete(oldest)
      if (composerRow === oldest) {
        composerRow = null
      }
    }
    rows.set(row, line)
    if (ACTIVITY.test(line)) {
      activityRows.add(row)
    } else if (complete) {
      activityRows.delete(row)
    }
    if (PLACEHOLDER.test(line.trimStart())) {
      composerRow = row
    } else if (composerRow === row) {
      composerRow = null
    }
  }

  const scanner = createTerminalEscapeScanner({
    onText(text) {
      for (const part of text.split(/(\r\n?|\n)/)) {
        if (part === '\r' || part.endsWith('\n')) {
          if (activityRows.has(row)) {
            paint(rows.get(row) ?? '', true)
          }
          column = 0
          if (part !== '\r') {
            row++
          }
        } else if (part) {
          if (column < 256) {
            const before = rows.get(row) ?? ''
            // The untouched suffix from a previous footer cannot prove this new paint is ready.
            paint(before.slice(0, column).padEnd(column) + part.slice(0, 256 - column))
          }
          column += part.length
        }
      }
    },
    onCsi(marker, params, final) {
      if (
        (final === 'J' && params === '2') ||
        (marker === '?' && final === 'l' && params === '2004')
      ) {
        rows.clear()
        activityRows.clear()
        composerRow = null
      } else if (final === 'H' || final === 'f') {
        if (activityRows.has(row)) {
          paint(rows.get(row) ?? '', true)
        }
        const [y, x] = params.split(';')
        row = Number(y) || 1
        column = (Number(x) || 1) - 1
      } else if (final === 'K') {
        paint(params === '2' ? '' : (rows.get(row) ?? '').slice(0, column), true)
      }
    }
  })
  return {
    observe(data) {
      scanner.observe(data)
      if (
        composerRow === null ||
        activityRows.size ||
        !DIVIDER.test((rows.get(composerRow + 1) ?? '').trim())
      ) {
        return { ready: false }
      }
      const footer = (rows.get(composerRow + 2) ?? '').trim()
      return {
        ready:
          !footer.includes('sending is paused') &&
          (WORKSPACE_FOOTER.test(footer) || CLIPPED_FOOTER.test(footer))
      }
    }
  }
}
