// LAB ONLY: the server's own tail and dialog code over captured terminal bytes, split at every byte near a dialog
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { normalizeTerminalChunk } from '../../src/main/runtime/terminal/output/terminal-ansi-normalization'
import { appendNormalizedToTailBuffer } from '../../src/main/runtime/terminal/output/tail/terminal-tail-buffer'
import { createTerminalLineRing } from '../../src/main/runtime/terminal/output/tail/terminal-line-ring'
import { readTerminalWaitText } from '../../src/main/runtime/terminal/wait/terminal-wait-tail-state'
import { detectTerminalWaitBlockedReason } from '../../src/main/runtime/terminal/wait/terminal-wait-detection'
import {
  createWaitBlockedCheckState,
  matchWaitBlockedKeyword
} from '../../src/main/runtime/terminal/wait/wait-blocked-check-state'

const runtime = 'bun' in process.versions ? 'bun' : 'node'
type Redraw = Parameters<typeof appendNormalizedToTailBuffer>[3]
function answers(chunks: string[]): string[] {
  let lines = createTerminalLineRing()
  let partial = ''
  let redraw: Redraw = null
  let pending = ''
  const state = createWaitBlockedCheckState()
  return chunks.map((chunk) => {
    const normal = normalizeTerminalChunk(chunk, pending)
    pending = normal.pendingAnsi
    const tail = appendNormalizedToTailBuffer(
      lines,
      partial,
      normal.text,
      redraw,
      normal.hasVerticalControl
    )
    lines = tail.lines
    partial = tail.partialLine
    redraw = tail.redrawCursor
    const text = readTerminalWaitText({
      tailBuffer: lines,
      tailPartialLine: partial,
      tailPreview: null
    })
    return `${detectTerminalWaitBlockedReason(text)}/${matchWaitBlockedKeyword(state, normal.text)}`
  })
}
for (const file of process.argv.slice(2).filter((name) => name.endsWith('.bin'))) {
  const text = readFileSync(file, 'utf8')
  const hash = createHash('sha256')
  // Byte by byte through the echoed command and through the dialog; the 60 KB between them in 4 KB pieces.
  const head = 900
  const foot = Math.max(head, text.length - 700)
  const chunks: string[] = Array.from(text.slice(0, head))
  for (let at = head; at < foot; at += 4096) {
    chunks.push(text.slice(at, Math.min(foot, at + 4096)))
  }
  chunks.push(...Array.from(text.slice(foot)))
  const stepwise = answers(chunks)
  hash.update(stepwise.join())
  let shown = ''
  let last = ''
  stepwise.forEach((answer, index) => {
    const reason = answer.split('/')[0]
    if (reason !== last) {
      shown += ` ${index}:${reason}`
      last = reason
    }
  })
  // Two pieces, cut at every position near the dialog and the echo.
  let cuts = 0
  for (let at = 1; at < text.length; at += at < head || at >= foot ? 1 : 997) {
    hash.update(answers([text.slice(0, at), text.slice(at)]).join())
    cuts++
  }
  console.log(
    `${runtime} ${file.split('/').at(-1)} steps ${chunks.length} cuts ${cuts} sha ${hash.digest('hex').slice(0, 16)}${shown}`
  )
}
