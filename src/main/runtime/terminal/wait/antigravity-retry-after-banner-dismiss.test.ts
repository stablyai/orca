import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { waitForWorkerAgentReady } from './launched-agent-composer-readiness'
import { isWorkerStartStillBlocked } from './antigravity-announcement-dismiss'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { ptyTuiIdleEvidence } from './tui-idle-evidence-source'
import { readTerminalWaitText } from './terminal-wait-tail-state'

const FIXED_NOW = 1_700_000_000_000
const COLS = 80
const ROWS = 24
const RULE = '─'.repeat(COLS)

const BANNER_SCREEN =
  `\x1b[2J\x1b[HAntigravity CLI 1.5.25\r\n` +
  `user@example.com (Google AI Ultra)\r\n` +
  `┃ Auto is now the default agent mode\r\n` +
  `┃ Edits and safe commands are auto-approved.\r\n` +
  `┃ esc to dismiss\r\n` +
  `${RULE}\r\n` +
  `> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                      auto · Gemini 4 Neon · high\x1b[7;3H`

const CLEAN_SCREEN =
  `\x1b[2J\x1b[HAntigravity CLI 1.5.25\r\n` +
  `user@example.com (Google AI Ultra)\r\n` +
  `${RULE}\r\n` +
  `> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                      auto · Gemini 4 Neon · high\x1b[4;3H`

const CLEAN_LINES = [
  'Antigravity CLI 1.5.25',
  'user@example.com (Google AI Ultra)',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                      auto · Gemini 4 Neon · high'
]

const BANNER_WITH_DRAFT_SCREEN =
  `\x1b[2J\x1b[HAntigravity CLI 1.5.25\r\n` +
  `user@example.com (Google AI Ultra)\r\n` +
  `┃ Auto is now the default agent mode\r\n` +
  `┃ esc to dismiss\r\n` +
  `${RULE}\r\n` +
  `> user is typing a draft\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                      auto · Gemini 4 Neon · high\x1b[6;25H`

class TestAntigravityRuntime extends OrcaRuntimeService {
  markProviderSnapshotPreferred(ptyId: string): void {
    this.providerSnapshotPreferredPtys.add(ptyId)
  }

  evaluateIdle(ptyId: string, acceptsMidTurnInput = true) {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      throw new Error(`Missing PTY ${ptyId}`)
    }
    return evaluateTuiIdle(
      ptyTuiIdleEvidence(
        this.tuiIdleEvidenceSource,
        pty,
        () => readTerminalWaitText(pty),
        acceptsMidTurnInput
      )
    )
  }
}

describe('Antigravity worker-start retry after banner dismiss (#59684)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it(
    'auto-dismisses an Antigravity announcement banner on a reused pane while refusing drafts',
    async () => {
      const runtime = new TestAntigravityRuntime()
      const ptyId = 'pty-agy-reuse-banner'
      const handle = 'term_agy_reuse_banner'
      const writes: string[] = []
      let seq = 1

      runtime.setPtyController({
        write: (_ptyId: string, data: string) => {
          writes.push(data)
          if (data === '\x1b') {
            queueMicrotask(() => {
              runtime.onPtyData(ptyId, CLEAN_SCREEN, ++seq)
            })
          }
          return true
        },
        kill: () => false,
        getForegroundProcess: async () => 'agy',
        getSize: () => ({ cols: COLS, rows: ROWS })
      })
      runtime.registerPty(ptyId, 'workspace')
      runtime.registerPreAllocatedHandleForPty(ptyId, handle)

      try {
        runtime.onPtyData(ptyId, `\x1b]0;agy\x07\x1b]133;C\x07${BANNER_SCREEN}`, seq)
        await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
        expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)

        // 1. Reused pane with active banner auto-dismisses with Esc and becomes ready.
        const ready = await waitForWorkerAgentReady(runtime, handle, {
          agent: 'antigravity',
          reusesTerminal: true,
          timeoutMs: 10_000
        })
        expect(ready).toMatchObject({
          satisfied: true,
          status: 'running'
        })
        expect(writes).toEqual(['\x1b'])

        // 2. Reused pane with a user draft in the composer must NOT send Esc and must stay unready.
        writes.length = 0
        runtime.onPtyData(ptyId, BANNER_WITH_DRAFT_SCREEN, ++seq)
        await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
        await expect(
          waitForWorkerAgentReady(runtime, handle, {
            agent: 'antigravity',
            reusesTerminal: true,
            timeoutMs: 400
          })
        ).rejects.toThrow('timeout')
        expect(writes).toEqual([])
      } finally {
        await runtime.onPtyExit(ptyId, 0)
      }
    },
    // Real PTY bookkeeping plus Antigravity banner dismiss and quiescence wait exceed the 5s default timeout.
    15_000
  )

  it('becomes ready on retry in the same pane after manual Esc dismissed the banner when readRuledScreen is unavailable (provider-preferred pane with stale tail)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    const runtime = new TestAntigravityRuntime()
    const ptyId = 'pty-agy-retry-provider'
    const handle = 'term_agy_retry_provider'
    const writes: string[] = []
    let seq = 1
    let outputSeq = 0
    let providerScreen = BANNER_SCREEN

    runtime.setPtyController({
      write: (_ptyId: string, data: string) => {
        writes.push(data)
        return true
      },
      kill: () => false,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: COLS, rows: ROWS }),
      canProvideAuthoritativeBufferSnapshot: () => true,
      serializeProviderBuffer: async () => ({
        data: providerScreen,
        cols: COLS,
        rows: ROWS,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: providerScreen === CLEAN_SCREEN ? CLEAN_LINES : [] }
      })
    })
    runtime.registerPty(ptyId, 'workspace')
    runtime.registerPreAllocatedHandleForPty(ptyId, handle)

    try {
      // Initial launch paints the banner into tailBuffer.
      outputSeq = runtime.onPtyData(ptyId, `\x1b]0;agy\x07\x1b]133;C\x07${BANNER_SCREEN}`, seq)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)

      // Pane prefers provider snapshots (e.g., adopted/reattached pane), so readRuledScreen returns null.
      runtime.markProviderSnapshotPreferred(ptyId)

      // User manually presses Esc: agy erases the banner in place (partial cursor-addressed update
      // that leaves the pre-Esc banner lines in tailBuffer), while the visible screen is now clean.
      providerScreen = CLEAN_SCREEN
      outputSeq = runtime.onPtyData(
        ptyId,
        '\x1b[3;1H\x1b[2K\x1b[4;1H\x1b[2K\x1b[5;1H\x1b[2K',
        ++seq
      )
      await vi.advanceTimersByTimeAsync(4_000)

      // Retry in the same pane (without --agent, as in `worker-start --retry-of ... --terminal <handle>`).
      const retryPromise = waitForWorkerAgentReady(runtime, handle, {
        agent: undefined,
        reusesTerminal: true,
        timeoutMs: 10_000
      })
      for (let i = 0; i < 100; i += 1) {
        await vi.advanceTimersByTimeAsync(50)
      }
      await expect(retryPromise).resolves.toMatchObject({
        satisfied: true,
        status: 'running'
      })
      // Must NOT send a spurious Esc since the user already dismissed the banner.
      expect(writes).toEqual([])
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('does not send Esc if a permission dialog replaces the banner during foreground inspection', async () => {
    const writes: string[] = []
    let readCount = 0
    const runtime = {
      waitForTerminal: vi.fn(async () => ({
        handle: 'term-agy-race',
        condition: 'tui-idle' as const,
        satisfied: false,
        status: 'running' as const,
        exitCode: null,
        blockedReason: 'agent-startup-menu-prompt' as const
      })),
      waitForFreshWorkerComposer: vi.fn(),
      getTerminalPtyIdForHandle: () => 'pty-agy-race',
      readLaunchedAgentForeground: vi.fn(async () => 'agent' as const),
      readTerminal: vi.fn(async () => {
        readCount += 1
        return {
          handle: 'term-agy-race',
          status: 'running' as const,
          nextCursor: '0',
          source: 'screen' as const,
          tail:
            readCount === 1
              ? [
                  'Antigravity CLI 1.5.25',
                  '┃ Auto is now the default agent mode',
                  '┃ esc to dismiss',
                  RULE,
                  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
                  RULE,
                  '? for shortcuts'
                ]
              : ['Permission required', 'Allow once  Reject'],
          truncated: false
        }
      }),
      sendTerminal: vi.fn(async (_handle: string, action: { text?: string }) => {
        if (action.text) {
          writes.push(action.text)
        }
        return { handle: 'term-agy-race', accepted: true, bytesWritten: action.text?.length ?? 0 }
      })
    }

    const result = await waitForWorkerAgentReady(runtime, 'term-agy-race', {
      agent: 'antigravity',
      reusesTerminal: true,
      timeoutMs: 5_000
    })
    expect(result).toMatchObject({
      satisfied: false,
      blockedReason: 'agent-startup-menu-prompt'
    })
    expect(writes).toEqual([])
    expect(readCount).toBe(2)
  })

  it('unblocks background readiness stillBlocked check only when re-probing readiness also clears', async () => {
    const blockedResult = {
      handle: 'term-agy-bg',
      condition: 'tui-idle' as const,
      satisfied: false,
      status: 'running' as const,
      exitCode: null,
      blockedReason: 'agent-startup-menu-prompt' as const
    }
    const cleanScreen = {
      handle: 'term-agy-bg',
      status: 'running' as const,
      nextCursor: '0',
      source: 'screen' as const,
      tail: CLEAN_LINES,
      truncated: false
    }

    // 1. Fresh clean screen refreshes the cache so the re-probe clears -> returns false.
    let refreshed = false
    await expect(
      isWorkerStartStillBlocked(
        {
          waitForTerminal: vi.fn(async () =>
            refreshed
              ? { ...blockedResult, satisfied: true, blockedReason: undefined }
              : blockedResult
          ),
          readTerminal: vi.fn(async () => {
            refreshed = true
            return cleanScreen
          })
        },
        'term-agy-bg',
        true
      )
    ).resolves.toBe(false)

    // 2. Clean screen did NOT refresh what waitForTerminal reads -> stays blocked to avoid spinning.
    await expect(
      isWorkerStartStillBlocked(
        {
          waitForTerminal: vi.fn(async () => blockedResult),
          readTerminal: vi.fn(async () => cleanScreen)
        },
        'term-agy-bg',
        true
      )
    ).resolves.toBe(true)

    // 3. screen-unavailable stays blocked.
    await expect(
      isWorkerStartStillBlocked(
        {
          waitForTerminal: vi.fn(async () => blockedResult),
          readTerminal: vi.fn(async () => ({
            ...cleanScreen,
            source: 'screen-unavailable' as const
          }))
        },
        'term-agy-bg',
        true
      )
    ).resolves.toBe(true)
  })

  it('holds provider-preferred Antigravity panes when the fresh provider screen contains a user draft', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    const runtime = new TestAntigravityRuntime()
    const ptyId = 'pty-agy-provider-draft'
    const handle = 'term_agy_provider_draft'
    const draftLines = [
      'Antigravity CLI 1.5.25',
      'user@example.com (Google AI Ultra)',
      RULE,
      '> user is typing a draft',
      RULE,
      '? for shortcuts                                      auto · Gemini 4 Neon · high'
    ]
    let seq = 1
    let outputSeq = 0

    runtime.setPtyController({
      write: () => true,
      kill: () => false,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: COLS, rows: ROWS }),
      canProvideAuthoritativeBufferSnapshot: () => true,
      serializeProviderBuffer: async () => ({
        data: '',
        cols: COLS,
        rows: ROWS,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: draftLines }
      })
    })
    runtime.registerPty(ptyId, 'workspace')
    runtime.registerPreAllocatedHandleForPty(ptyId, handle)

    try {
      outputSeq = runtime.onPtyData(ptyId, `\x1b]0;agy\x07\x1b]133;C\x07${BANNER_SCREEN}`, seq)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)

      runtime.markProviderSnapshotPreferred(ptyId)
      outputSeq = runtime.onPtyData(
        ptyId,
        '\x1b[3;1H\x1b[2K\x1b[4;1H\x1b[2K\x1b[5;1H\x1b[2K',
        ++seq
      )
      await vi.advanceTimersByTimeAsync(4_000)

      // Populate the fresh provider screen containing a user draft (no banner).
      await runtime.readTerminal(handle, { screen: true })
      // Stale tail banner is cleared, but the provider draft must hold readiness (never ready-weak).
      expect(runtime.evaluateIdle(ptyId)).toEqual({ kind: 'pending', quietForeground: 'closed' })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('allows official Request-review mode placeholder (and soft-wrapped placeholders) on a provider-preferred pane without treating them as drafts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    const runtime = new TestAntigravityRuntime()
    const ptyId = 'pty-agy-provider-request-review'
    const handle = 'term_agy_provider_request_review'
    const requestReviewLines = [
      'Antigravity CLI 1.5.25',
      'user@example.com (Google AI Ultra)',
      RULE,
      '> Request-review mode: file edits need approval',
      '(shift+tab to cycle)',
      RULE,
      '? for shortcuts                                      auto · Gemini 4 Neon · high'
    ]
    let seq = 1
    let outputSeq = 0

    runtime.setPtyController({
      write: () => true,
      kill: () => false,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: COLS, rows: ROWS }),
      canProvideAuthoritativeBufferSnapshot: () => true,
      serializeProviderBuffer: async () => ({
        data: '',
        cols: COLS,
        rows: ROWS,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: requestReviewLines }
      })
    })
    runtime.registerPty(ptyId, 'workspace')
    runtime.registerPreAllocatedHandleForPty(ptyId, handle)

    try {
      outputSeq = runtime.onPtyData(ptyId, `\x1b]0;agy\x07\x1b]133;C\x07${BANNER_SCREEN}`, seq)
      await runtime.serializeHiddenOutputRecoveryBuffer(ptyId)
      expect(await runtime.isTerminalRunningSettledPromptAgent(handle)).toBe(true)

      runtime.markProviderSnapshotPreferred(ptyId)
      outputSeq = runtime.onPtyData(
        ptyId,
        '\x1b[3;1H\x1b[2K\x1b[4;1H\x1b[2K\x1b[5;1H\x1b[2K',
        ++seq
      )
      await vi.advanceTimersByTimeAsync(4_000)

      await runtime.readTerminal(handle, { screen: true })
      expect(runtime.evaluateIdle(ptyId)).toEqual({ kind: 'ready-weak' })
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('re-waits once without sending Esc when the banner disappears during foreground inspection', async () => {
    const writes: string[] = []
    let readCount = 0
    let waitCount = 0
    const runtime = {
      waitForTerminal: vi.fn(async () => {
        waitCount += 1
        return {
          handle: 'term-agy-mid-probe',
          condition: 'tui-idle' as const,
          satisfied: waitCount > 1,
          status: 'running' as const,
          exitCode: null,
          ...(waitCount === 1 ? { blockedReason: 'agent-startup-menu-prompt' as const } : {})
        }
      }),
      waitForFreshWorkerComposer: vi.fn(),
      getTerminalPtyIdForHandle: () => 'pty-agy-mid-probe',
      readLaunchedAgentForeground: vi.fn(async () => 'agent' as const),
      readTerminal: vi.fn(async () => {
        readCount += 1
        return {
          handle: 'term-agy-mid-probe',
          status: 'running' as const,
          nextCursor: '0',
          source: 'screen' as const,
          tail:
            readCount === 1
              ? [
                  'Antigravity CLI 1.5.25',
                  '┃ Auto is now the default agent mode',
                  '┃ esc to dismiss',
                  RULE,
                  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
                  RULE,
                  '? for shortcuts'
                ]
              : CLEAN_LINES,
          truncated: false
        }
      }),
      sendTerminal: vi.fn(async (_handle: string, action: { text?: string }) => {
        if (action.text) {
          writes.push(action.text)
        }
        return {
          handle: 'term-agy-mid-probe',
          accepted: true,
          bytesWritten: action.text?.length ?? 0
        }
      })
    }

    const result = await waitForWorkerAgentReady(runtime, 'term-agy-mid-probe', {
      agent: 'antigravity',
      reusesTerminal: true,
      timeoutMs: 5_000
    })
    expect(result).toMatchObject({ satisfied: true, status: 'running' })
    expect(writes).toEqual([])
    expect(readCount).toBe(2)
    expect(waitCount).toBe(2)
  })
})
