import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { visibleNonBlankTerminalLines } from '../output/tail/terminal-tail-read'
import { hasAntigravityComposerBox } from './antigravity-readiness-screen'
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
const TURN_START_ECHO = '\x1b[2J\x1b[H\x1b]0;Antigravity working\x07\x1b[?25lGenerating...\r\n'
const HEADER_REDRAW = '\x1b[6A\t\t   Gemini 3.8 Flash (High)\x1b[K\r\n'

function createAntigravityRuntime(onWrite?: (runtime: OrcaRuntimeService, data: string) => void) {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      onWrite?.(runtime, data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'agy',
    getSize: () => ({ cols: 120, rows: 40 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches the runtime PTY registration harness used across terminal runtime tests.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string }>
    handles: Map<string, unknown>
  }
  internals.registerPty('pty-agy', 'wt-agy')
  const pty = internals.ptysById.get('pty-agy')!
  pty.launchAgent = 'antigravity'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  return { runtime, handle, writes }
}

describe('stale trust-dialog detection across rendered screen and prompt send (#55072)', () => {
  it('blocks while trust dialog is active, clears immediately once dismissed, and sends Enter even after paste overwrites the bare caret', async () => {
    let now = 10_000
    const { runtime, handle, writes } = createAntigravityRuntime((rt, data) => {
      if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        rt.onPtyData('pty-agy', PASTE_ECHO, ++now)
      } else if (data === '\r') {
        rt.onPtyData('pty-agy', TURN_START_ECHO, ++now)
      }
    })
    try {
      // 1. Active trust dialog on screen blocks both agentWait and terminal send.
      const exitAltIndex = TRUST_DIALOG.indexOf('\x1b[40d\x1b[?1049l')
      const trustWithoutExit =
        exitAltIndex === -1 ? TRUST_DIALOG : TRUST_DIALOG.slice(0, exitAltIndex)
      runtime.onPtyData('pty-agy', trustWithoutExit, ++now)
      expect(await runtime.getTerminalInteractiveWait(handle)).toMatchObject({
        source: 'prompt-text',
        reason: 'agent-trust-workspace'
      })
      await expect(
        runtime.sendTerminalAgentPrompt(handle, 'hello world', { inputKind: 'driving' })
      ).rejects.toThrow('agent_prompt_blocked')
      expect(writes).toEqual([])

      // 2. Answering the dialog exits alt-screen and paints the composer. Even without 3s quiet
      //    and even after a cursor-up redraw splices `>` from tailBuffer, agentWait stays clear.
      runtime.onPtyData('pty-agy', `\x1b[?1049l${READY_COMPOSER}`, ++now)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()

      runtime.onPtyData('pty-agy', HEADER_REDRAW, ++now)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()

      // 3. Re-paint clean composer then send prompt: paste overwrites `>` with `[Pasted text #1 ...]`,
      //    leaving the old trust dialog in tailBuffer, yet Enter still lands and agentWait stays clear.
      runtime.onPtyData('pty-agy', `\x1b[2J\x1b[H${READY_COMPOSER}`, ++now)
      const sent = await runtime.sendTerminalAgentPrompt(handle, 'fix the bug', {
        inputKind: 'driving'
      })
      expect(sent.accepted).toBe(true)
      expect(writes.filter((chunk) => chunk === '\r')).toHaveLength(1)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
    } finally {
      await runtime.onPtyExit('pty-agy', 0)
    }
  })

  it('keeps agentWait clear and sends Enter when pasted draft lands with no prior poll or quiescence', async () => {
    let now = 20_000
    const { runtime, handle, writes } = createAntigravityRuntime((rt, data) => {
      if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        rt.onPtyData('pty-agy', PASTE_ECHO, ++now)
      } else if (data === '\r') {
        rt.onPtyData('pty-agy', TURN_START_ECHO, ++now)
      }
    })
    try {
      runtime.onPtyData('pty-agy', TRUST_DIALOG, ++now)
      runtime.onPtyData('pty-agy', READY_COMPOSER, ++now)
      // No prior getTerminalInteractiveWait and no 3s quiescence: send immediately after trust dismissal.
      const sent = await runtime.sendTerminalAgentPrompt(handle, 'ship it', {
        inputKind: 'driving'
      })
      expect(sent.accepted).toBe(true)
      expect(writes.filter((chunk) => chunk === '\r')).toHaveLength(1)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
    } finally {
      await runtime.onPtyExit('pty-agy', 0)
    }
  })

  it('keeps agentWait clear while pasted draft sits in the composer without Enter', async () => {
    let now = 30_000
    const { runtime, handle } = createAntigravityRuntime()
    try {
      runtime.onPtyData('pty-agy', TRUST_DIALOG, ++now)
      runtime.onPtyData('pty-agy', READY_COMPOSER, ++now)
      runtime.onPtyData('pty-agy', PASTE_ECHO, ++now)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
    } finally {
      await runtime.onPtyExit('pty-agy', 0)
    }
  })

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

  it('matches Antigravity drafted/ready composer fixtures and rejects dialogs and pickers', async () => {
    const replay = async (name: string) => {
      const em = new HeadlessEmulator({ cols: 120, rows: 40, scrollback: 0 })
      try {
        await em.write(readFileSync(join(FIXTURES_DIR, name), 'utf8'))
        return visibleNonBlankTerminalLines(em.getVisibleLines())
      } finally {
        em.dispose()
      }
    }
    expect(
      hasAntigravityComposerBox(await replay('antigravity-1-4-11-draft-with-background-task.txt'))
    ).toBe(true)
    expect(
      hasAntigravityComposerBox(await replay('antigravity-ready-account-info-hidden.txt'))
    ).toBe(true)
    expect(hasAntigravityComposerBox(await replay('antigravity-dialog-trust-workspace.txt'))).toBe(
      false
    )
    expect(hasAntigravityComposerBox(await replay('antigravity-dialog-model-picker.txt'))).toBe(
      false
    )
    expect(hasAntigravityComposerBox(await replay('antigravity-dialog-command-palette.txt'))).toBe(
      false
    )
  })
})
