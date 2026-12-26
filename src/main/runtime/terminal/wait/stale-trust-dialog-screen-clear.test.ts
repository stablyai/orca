import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeTerminalTailWaitState,
  tailGainedNewerBlockedReason,
  type TerminalTailWaitState
} from './terminal-wait-tail-state'
import { createTerminalLineRing } from '../output/tail/terminal-line-ring'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'

const FIXTURES_DIR = join(process.cwd(), 'src/main/runtime/__fixtures__')
const TRUST_DIALOG = readFileSync(
  join(FIXTURES_DIR, 'antigravity-dialog-trust-workspace.txt'),
  'utf8'
)
// Strip the trailing exit sequence from the captured ready session so the composer stays painted.
const READY_COMPOSER_RAW = readFileSync(
  join(FIXTURES_DIR, 'antigravity-ready-account-info-hidden.txt'),
  'utf8'
)
  .split(/\r?\n/)
  .slice(0, 11)
  .join('\r\n')
const READY_COMPOSER_TAIL = '\x1b[>4m\x1b[=0;1u'
const READY_COMPOSER = READY_COMPOSER_RAW.endsWith(READY_COMPOSER_TAIL)
  ? READY_COMPOSER_RAW.slice(0, -READY_COMPOSER_TAIL.length)
  : READY_COMPOSER_RAW
const PASTE_ECHO =
  '\x1b[?25l[Pasted text #1 +5 lines]\r\n\x1b[90m────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\x1b[m\r\n\x1b[90m? for shortcuts\x1b[m\x1b[2A\x1b[28C\x1b[?25h'

describe('stale trust-dialog detection across rendered screen and prompt send (#55072)', () => {
  it('never re-stamps an already-dismissed trust dialog on paste, but still stamps a genuinely newer dialog', () => {
    let ring = createTerminalLineRing({ trackSentinels: true })
    let partial = ''
    let pending = ''
    let cursor: ReturnType<typeof appendNormalizedToTailBuffer>['redrawCursor'] = null
    let prev: TerminalTailWaitState = { waitText: '', signal: null, fromTail: false }

    const feed = (chunk: string) => {
      const norm = normalizeTerminalChunk(chunk, pending)
      pending = norm.pendingAnsi
      const next = appendNormalizedToTailBuffer(
        ring,
        partial,
        norm.text,
        cursor,
        norm.hasVerticalControl
      )
      ring = next.lines
      partial = next.partialLine
      cursor = next.redrawCursor
      const state = computeTerminalTailWaitState(ring, partial, () => '')
      const gained = tailGainedNewerBlockedReason(prev, state, norm.text)
      prev = state
      return { state, gained }
    }

    expect(feed(TRUST_DIALOG).gained).toBe(true)
    expect(feed(READY_COMPOSER)).toMatchObject({ state: { signal: null }, gained: false })
    // Uncovering the old trust dialog when paste overwrites `>` must not trigger a new permission observation.
    expect(feed(PASTE_ECHO).gained).toBe(false)
    // A genuinely new permission prompt arriving afterwards must still trigger.
    expect(feed('\r\nPermission required\r\nAllow once  Reject\r\n').gained).toBe(true)
  })
})
