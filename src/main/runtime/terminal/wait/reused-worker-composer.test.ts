import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { waitForWorkerAgentReady } from './launched-agent-composer-readiness'

// oxlint-disable-next-line no-control-regex -- OSC title sequences start with ESC and end with BEL or ST.
const OSC_TITLE = /\x1b\][012];[^\x07\x1b]*(?:\x07|\x1b\\)/g

// Real Claude Code 2.1.291 capture ending at its empty composer (cursor at row 37, col 3), with
// Claude's own titles removed so only the shell wrapper's `env` title names the pane.
const claudeIdleCapture = readFileSync(
  join(__dirname, '../../__fixtures__/claude-interrupt-idle-usage-supported.txt'),
  'utf8'
).replace(OSC_TITLE, '')

it(
  'accepts a reused Claude composer painted before dispatch under a shell wrapper title',
  async () => {
    const runtime = new OrcaRuntimeService()
    const ptyId = 'pty-worker'
    const handle = 'term_worker'
    runtime.setPtyController({
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => 'claude',
      getSize: () => ({ cols: 120, rows: 40 })
    })
    runtime.registerPty(ptyId, 'workspace')
    runtime.registerPreAllocatedHandleForPty(ptyId, handle)
    try {
      runtime.onPtyData(ptyId, `\x1b]0;env\x07\x1b]133;C\x07${claudeIdleCapture}\x1b[37;3Hdraft`, 1)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)
      const waitForReuse = (timeoutMs: number) =>
        waitForWorkerAgentReady(runtime, handle, {
          reusesTerminal: true,
          agent: undefined,
          timeoutMs
        })
      await expect(waitForReuse(50)).rejects.toThrow('timeout')
      runtime.onPtyData(ptyId, '\x1b[37;3H\x1b[K', 2)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      // Why a wait budget under the test timeout: a regression then fails on this assertion.
      await expect(waitForReuse(3_000)).resolves.toMatchObject({
        satisfied: true,
        status: 'running'
      })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  },
  // Real PTY bookkeeping plus a 3s reuse wait exceed the default 5s test timeout.
  10_000
)

function qoderPostTurnScreen(hint: string, composer: string): string {
  const rule = '─'.repeat(100)
  const rows = [' > Round 1 task', ' Done.', `${' '.repeat(84)}${hint}`, rule, ' YOLO', rule]
  return `\x1b[?25l\x1b[2J\x1b[H${[...rows, composer, rule, ' Qwen-4.0-Max Model'].join('\r\n')}\x1b[7;4H`
}

it(
  'accepts a reused Qoder composer whose prompt suggestion replaced the placeholder (#53789)',
  async () => {
    const runtime = new OrcaRuntimeService()
    const ptyId = 'pty-qoder'
    const handle = 'term_qoder'
    runtime.setPtyController({
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => 'qodercli',
      getSize: () => ({ cols: 100, rows: 32 })
    })
    runtime.registerPty(ptyId, 'workspace')
    runtime.registerPreAllocatedHandleForPty(ptyId, handle)
    const waitForReuse = (timeoutMs: number) =>
      waitForWorkerAgentReady(runtime, handle, { reusesTerminal: true, agent: 'qoder', timeoutMs })
    try {
      // A recalled draft parks the caret at its start and hides the empty-buffer hint.
      const draft = qoderPostTurnScreen('', ' * \x1b[7mf\x1b[27mix the flaky test')
      runtime.onPtyData(ptyId, `\x1b]0;◇ Qoder CLI | Ready\x07${draft}`, 1)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      await expect(waitForReuse(50)).rejects.toThrow('timeout')
      const suggestion = ' * \x1b[7mR\x1b[27m\x1b[38;2;108;112;134mun the test suite\x1b[39m'
      runtime.onPtyData(ptyId, qoderPostTurnScreen('? for shortcuts', suggestion), 2)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      await expect(waitForReuse(3_000)).resolves.toMatchObject({
        satisfied: true,
        status: 'running'
      })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  },
  // Real PTY bookkeeping plus a 3s reuse wait exceed the default 5s test timeout.
  10_000
)

function antigravityPostTurnScreen(args: {
  cols: number
  above?: readonly string[]
  composer: string
  cursorRow: number
  cursorCol: number
  belowRule: readonly string[]
}): string {
  const rule = '─'.repeat(args.cols)
  const lines = [...(args.above ?? []), rule, args.composer, rule, ...args.belowRule]
  return `\x1b[2J\x1b[H${lines.join('\r\n')}\x1b[${args.cursorRow};${args.cursorCol}H`
}

it('accepts reused Antigravity composers on narrow wrapped and dim screens while rejecting drafts, busy tips, pickers, stale reflows, and mid-sync frames', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_700_000_000_000)
  const runtime = new OrcaRuntimeService()
  const ptyId = 'pty-agy-reuse'
  const handle = 'term_agy_reuse'
  let cols = 60
  let rows = 24
  const idleHint = '? for shortcuts'
  const customFooter = '📁 orca · main'
  const wrappedModeHint = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
  const wrappedDraft =
    '> Dark mode: update the colors of the settings screen and check the contrast'
  runtime.setPtyController({
    write: () => false,
    kill: () => false,
    getForegroundProcess: async () => 'agy',
    getSize: () => ({ cols, rows })
  })
  runtime.registerPty(ptyId, 'workspace')
  runtime.registerPreAllocatedHandleForPty(ptyId, handle)
  const waitForReuse = (timeoutMs: number) =>
    waitForWorkerAgentReady(runtime, handle, {
      reusesTerminal: true,
      agent: 'antigravity',
      timeoutMs
    })
  const paint = async (chunk: string) => {
    runtime.onPtyData(ptyId, chunk, Date.now())
    await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
  }
  const runReuse = async () => {
    const settled = waitForReuse(500).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error)
      })
    )
    await vi.advanceTimersByTimeAsync(600)
    return settled
  }
  try {
    // Post-turn agy sets its OSC title to the conversation summary (`lastAgentStatus === null`).
    await paint(
      `\x1b]0;Investigate readiness timeout\x07\x1b]133;C\x07${antigravityPostTurnScreen({
        cols,
        composer: wrappedModeHint,
        cursorRow: 2,
        cursorCol: 3,
        belowRule: ['esc to cancel']
      })}`
    )
    expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)

    // 1. Busy, typed/recalled drafts (custom/native/tray/idle footers), spinner+Tip, and picker footers all hold once quiet.
    const holdCases: Parameters<typeof antigravityPostTurnScreen>[0][] = [
      { cols, composer: wrappedModeHint, cursorRow: 2, cursorCol: 3, belowRule: ['esc to cancel'] },
      {
        cols,
        composer: '> Auto mode: fix the login bug in auth.ts',
        cursorRow: 2,
        cursorCol: 42,
        belowRule: [idleHint]
      },
      {
        cols,
        composer: '> Auto mode: my custom draft mentioning the (shift+tab to cycle)',
        cursorRow: 2,
        cursorCol: 3,
        belowRule: [idleHint]
      },
      {
        cols,
        composer: wrappedModeHint,
        cursorRow: 3,
        cursorCol: 10,
        belowRule: [idleHint]
      },
      { cols, composer: wrappedDraft, cursorRow: 2, cursorCol: 12, belowRule: [customFooter] },
      {
        cols,
        composer: wrappedDraft,
        cursorRow: 2,
        cursorCol: 12,
        belowRule: ['auto · Gemini 4 Neon · high · 1 task(s) · /tasks']
      },
      {
        cols,
        composer: wrappedDraft,
        cursorRow: 2,
        cursorCol: 3,
        belowRule: ['● [14:46:49] sleep 300 running', '─'.repeat(cols), customFooter]
      },
      {
        cols,
        composer: wrappedDraft,
        cursorRow: 2,
        cursorCol: 3,
        belowRule: ['auto · Gemini 4 Neon · high']
      },
      {
        cols,
        above: ['⣷ Generating...'],
        composer: '> \x1b[2mAsk about tests\x1b[22m',
        cursorRow: 3,
        cursorCol: 3,
        belowRule: [idleHint]
      },
      {
        cols,
        above: ['⣷ Generating...', '└ Tip: In request-review mode, file edits need approval.'],
        composer: '> \x1b[2mAsk about tests\x1b[22m',
        cursorRow: 4,
        cursorCol: 3,
        belowRule: [idleHint]
      },
      {
        cols,
        above: ['⣷ Generating...', '└ Tip: In request-review mode, file edits need approval.'],
        composer: wrappedModeHint,
        cursorRow: 4,
        cursorCol: 3,
        belowRule: [customFooter]
      },
      {
        cols,
        composer: wrappedModeHint,
        cursorRow: 2,
        cursorCol: 3,
        belowRule: ['↑/↓ Navigate · enter Select · tab Complete']
      }
    ]
    for (const screen of holdCases) {
      await paint(antigravityPostTurnScreen(screen))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(await runReuse()).toEqual({ ok: false, message: 'timeout' })
    }

    // 2. Dimmed wrapped mode placeholder with background tasks holds until quiet, then settles via reusable composer.
    await paint(
      antigravityPostTurnScreen({
        cols,
        composer:
          '> \x1b[2mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[22m',
        cursorRow: 2,
        cursorCol: 3,
        belowRule: ['  ● [14:46:49] sleep 300 running', '─'.repeat(cols), idleHint]
      })
    )
    expect(await runReuse()).toEqual({ ok: false, message: 'timeout' })
    await vi.advanceTimersByTimeAsync(3_500)
    expect(await runReuse()).toMatchObject({
      ok: true,
      value: { satisfied: true, status: 'running' }
    })

    // 3. Dimmed prompt suggestion settles on a caught-up frame, but holds during DECSET 2026 sync-output or unrepainted reflow.
    const dimScreen = antigravityPostTurnScreen({
      cols,
      composer: '> \x1b[2mAsk about tests\x1b[22m',
      cursorRow: 2,
      cursorCol: 3,
      belowRule: [idleHint]
    })
    await paint(`${dimScreen}\x1b[?2026h`)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await runReuse()).toEqual({ ok: false, message: 'timeout' })

    await paint(`\x1b[?2026l${dimScreen}`)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await runReuse()).toMatchObject({
      ok: true,
      value: { satisfied: true, status: 'running' }
    })

    rows += 1
    runtime.reflowHeadlessTerminalToPtyGrid(ptyId, cols, rows)
    await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await runReuse()).toEqual({ ok: false, message: 'timeout' })

    // 4. 20-col minimum viewport: 5-row wrapped Tip+spinner and recalled `(shift+tab to cycle)` draft hold;
    //    official 4-row Auto mode placeholder settles, and announcement banner blocks.
    cols = 20
    runtime.resizeHeadlessTerminalToPtyGrid(ptyId, cols, rows)
    for (const screen of [
      {
        cols,
        above: [
          '⣷ Generating...',
          '└ Tip: In request-review mode, file edits are shown for approval before being applied.'
        ],
        composer: '> \x1b[2mAsk about tests\x1b[22m',
        cursorRow: 8,
        cursorCol: 3,
        belowRule: [customFooter]
      },
      {
        cols,
        composer: '> Dark mode: fix the help dialog for the shortcut (shift+tab to cycle)',
        cursorRow: 2,
        cursorCol: 3,
        belowRule: [customFooter]
      },
      {
        cols,
        composer: '> Dark mode: fix the help dialog for the shortcut (shift+tab to cycle)',
        cursorRow: 2,
        cursorCol: 3,
        belowRule: [idleHint]
      },
      {
        cols,
        composer: '> Auto mode: fix the help dialog for the shortcut (shift+tab to cycle)',
        cursorRow: 5,
        cursorCol: 10,
        belowRule: [idleHint]
      },
      {
        cols,
        composer: '> Auto mode: fix the help dialog for the shortcut (shift+tab to cycle)',
        cursorRow: 2,
        cursorCol: 3,
        belowRule: [idleHint]
      },
      {
        cols,
        composer: wrappedModeHint,
        cursorRow: 5,
        cursorCol: 10,
        belowRule: [idleHint]
      }
    ]) {
      await paint(antigravityPostTurnScreen(screen))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(await runReuse()).toEqual({ ok: false, message: 'timeout' })
    }

    for (const officialHint of [
      wrappedModeHint,
      '> Request-review mode: file edits need approval (shift+tab to cycle)'
    ]) {
      await paint(
        antigravityPostTurnScreen({
          cols,
          composer: officialHint,
          cursorRow: 2,
          cursorCol: 3,
          belowRule: [idleHint]
        })
      )
      await vi.advanceTimersByTimeAsync(4_000)
      expect(await runReuse()).toMatchObject({
        ok: true,
        value: { satisfied: true, status: 'running' }
      })
    }

    await paint(
      antigravityPostTurnScreen({
        cols,
        above: ['┃ esc to dismiss'],
        composer: wrappedModeHint,
        cursorRow: 3,
        cursorCol: 3,
        belowRule: [idleHint]
      })
    )
    await vi.advanceTimersByTimeAsync(4_000)
    expect(await runReuse()).toMatchObject({
      ok: true,
      value: { satisfied: false, blockedReason: 'agent-startup-menu-prompt' }
    })
  } finally {
    vi.useRealTimers()
    await runtime.onPtyExit(ptyId, 0)
  }
})
