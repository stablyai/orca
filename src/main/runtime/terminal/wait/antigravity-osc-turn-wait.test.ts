import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'
import { readTuiIdleHookTurn } from './tui-idle-hook-lane'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import './launched-agent-composer-readiness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const FIXED_NOW = 1_700_000_000_000
const RULE = '─'.repeat(80)

/** Exact bottom rows from issue #95285: artifact review over idle composer with custom 2-row statusLine. */
const ARTIFACT_REVIEW_CUSTOM_STATUS_LINES = [
  '                                                        1 artifact · /artifact to review',
  RULE,
  '  > Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
  RULE,
  '   Neon High | Plan ? | Accept Edits │ repo │ main │ Reviewing',
  '  Context ██████░░░░ 64% │ Usage █████████░ 88% (↻ 1h 49m) | ████████░░ 84% (↻ 4d 19h)'
]

const ARTIFACT_REVIEW_DEFAULT_STATUS_LINES = [
  '1 artifact · /artifact to review',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                          auto · Gemini 4 Neon · high'
]

const REAL_PERMISSION_DIALOG_LINES = [
  'Command',
  RULE,
  'Requesting permission for:',
  "   printf 'two\\n'",
  'Run this command?',
  '> 1. Yes, run command',
  '  2. No, cancel',
  '  ↑/↓ Navigate · tab Amend',
  'esc to cancel'
]

const REAL_QUESTION_PICKER_LINES = [
  'Which database should we target?',
  '> 1. Postgres',
  '  2. SQLite',
  '  ↑/↓ Navigate · enter Select'
]

const OSC_APPROVE_PLAN =
  '\x1b]7501;state=blocked:kind=permission:app=antigravity:title=UGxhbg==:msg=QXBwcm92ZSBwbGFu\x1b\\'

/** The same wait reported again with other text, which the status projector does not drop. */
const OSC_APPROVE_PLAN_CHANGED =
  '\x1b]7501;state=blocked:kind=permission:app=antigravity:title=UGxhbg==:msg=QXBwcm92ZSBwbGFuIHYy\x1b\\'
const OSC_WORKING = '\x1b]7501;state=working:app=antigravity\x1b\\'

const screenBytes = (lines: readonly string[], row: number) =>
  `\x1b[H\x1b[2J\x1b[${row};1H${lines.join('\r\n')}`
const COMPOSER_BYTES = `${screenBytes(ARTIFACT_REVIEW_CUSTOM_STATUS_LINES, 30)}\x1b[32;4H`
const DIALOG_BYTES = screenBytes(REAL_PERMISSION_DIALOG_LINES, 25)
const PASTED_BYTES = `${screenBytes(
  ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.map((line, index) =>
    index === 2 ? '> Follow up brief' : line
  ),
  30
)}\x1b[32;20H`

function makePty(overrides: Partial<RuntimePtyWorktreeRecord> = {}): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'pty-agy',
    incarnationId: 'inc-agy',
    worktreeId: 'repo::/wt',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: 'antigravity',
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: 'agy',
    lastOscTitleAt: 1,
    lastOscTitleEpochMs: FIXED_NOW,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: FIXED_NOW - 5_000,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailCutLineNumbers: [],
    tailLinesTotal: 0,
    tailPreview: null,
    waitBlockedAt: null,
    ...overrides
  }
}

function makeObservation(
  origin: 'osc' | 'hook',
  revision: number,
  observedAt = FIXED_NOW
): NonNullable<AgentStatusIpcPayload['observation']> {
  return {
    origin,
    authorityId: 'test-authority',
    incarnation: 1,
    revision,
    observedAt
  }
}

function makeOscRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab-1:leaf-1',
    terminalHandle: 'term-agy',
    connectionId: null,
    agentType: 'antigravity',
    state: 'waiting',
    prompt: '',
    receivedAt: FIXED_NOW,
    stateStartedAt: FIXED_NOW,
    mainAgent: { state: 'waiting', stateStartedAt: FIXED_NOW },
    observation: makeObservation('osc', 1),
    programStatus: {
      state: 'blocked',
      kind: 'permission',
      message: 'Approve plan',
      observedAt: FIXED_NOW
    },
    ...overrides
  }
}

function makeSource(
  row: AgentStatusIpcPayload | null,
  overrides: Partial<TuiIdleEvidenceSource> = {}
): TuiIdleEvidenceSource {
  return {
    quiescenceMs: 3_000,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => 'antigravity',
    getFirstPartyAgentStatus: () => ({ state: 'waiting', updatedAt: FIXED_NOW }),
    getHookTurn: (_ptyId, agent) =>
      row
        ? readTuiIdleHookTurn({
            agent,
            handles: ['term-agy'],
            paneKeys: ['tab-1:leaf-1'],
            hookRows: [row],
            resolveBlockedText: () => null
          })
        : null,
    readScreenLines: () => null,
    readRuledScreen: () => ({
      lines: ARTIFACT_REVIEW_CUSTOM_STATUS_LINES,
      alternateScreen: false
    }),
    readCaughtUpRuledScreen: () => ({
      lines: ARTIFACT_REVIEW_CUSTOM_STATUS_LINES,
      alternateScreen: false
    }),
    ...overrides
  }
}

type BriefPane = {
  paint: (data: string) => void
  readActivity: () => unknown
  /** Keeps the screen behind the output for `ms`. */
  holdScreen: (ms: number) => void
  setHookRow: (row: Partial<AgentStatusIpcPayload>) => void
}
type BriefResult = { error: string | null; pasted: boolean; entered: boolean }

describe('Antigravity OSC blocked:permission/question over idle composer (#95285)', () => {
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('settles tui-idle for Antigravity OSC blocked:permission and blocked:question when idle composer is on screen with no open feedback hook', () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    for (const kind of ['permission', 'question'] as const) {
      const row = makeOscRow({
        programStatus: { state: 'blocked', kind, message: 'Approve plan', observedAt: FIXED_NOW }
      })
      for (const lines of [
        ARTIFACT_REVIEW_CUSTOM_STATUS_LINES,
        ARTIFACT_REVIEW_DEFAULT_STATUS_LINES
      ]) {
        const screen = { lines, alternateScreen: false }
        const verdict = evaluateTuiIdle(
          ptyTuiIdleEvidence(
            makeSource(row, {
              readRuledScreen: () => screen,
              readCaughtUpRuledScreen: () => screen
            }),
            makePty(),
            () => lines.join('\n')
          )
        )
        expect(verdict, `${kind} / ${lines.at(-1)}`).toEqual({ kind: 'ready-strong' })
      }
    }

    // altScreenMode: "always" with caught-up idle composer also settles instead of blocking.
    const altScreen = { lines: ARTIFACT_REVIEW_CUSTOM_STATUS_LINES, alternateScreen: true }
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(makeOscRow(), {
            readRuledScreen: () => altScreen,
            readCaughtUpRuledScreen: () => altScreen
          }),
          makePty(),
          () => ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'ready-strong' })

    // Before quiescence elapses, stays pending (never blocked).
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(makeOscRow()),
          makePty({ lastOutputAt: FIXED_NOW - 500 }),
          () => ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // Hooks OFF (no hook row at all, only firstPartyStatus waiting) also settles on idle composer.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(makeSource(null), makePty(), () =>
          ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'ready-strong' })
  })

  it('still blocks for real Antigravity interactive dialogs, missing trusted screen, or non-idle composer screens', () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    const oscRow = makeOscRow()

    // Real permission confirmation dialog.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(oscRow, {
            readRuledScreen: () => ({
              lines: REAL_PERMISSION_DIALOG_LINES,
              alternateScreen: false
            }),
            readCaughtUpRuledScreen: () => ({
              lines: REAL_PERMISSION_DIALOG_LINES,
              alternateScreen: false
            })
          }),
          makePty(),
          () => REAL_PERMISSION_DIALOG_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Real ask_question picker dialog.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(
            makeOscRow({
              programStatus: { state: 'blocked', kind: 'question', observedAt: FIXED_NOW }
            }),
            {
              readRuledScreen: () => ({
                lines: REAL_QUESTION_PICKER_LINES,
                alternateScreen: false
              }),
              readCaughtUpRuledScreen: () => ({
                lines: REAL_QUESTION_PICKER_LINES,
                alternateScreen: false
              })
            }
          ),
          makePty(),
          () => REAL_QUESTION_PICKER_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Missing trusted screen fails closed.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(oscRow, {
            readRuledScreen: () => null,
            readCaughtUpRuledScreen: () => null
          }),
          makePty(),
          () => ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Unsent draft in composer does not settle.
    const draftLines = [
      '1 artifact · /artifact to review',
      RULE,
      '> my half typed reply',
      RULE,
      '   Neon High | Plan ? | Accept Edits │ repo │ main │ Reviewing'
    ]
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(oscRow, {
            readRuledScreen: () => ({ lines: draftLines, alternateScreen: false }),
            readCaughtUpRuledScreen: () => ({ lines: draftLines, alternateScreen: false })
          }),
          makePty(),
          () => draftLines.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
  })

  it('still blocks for hook-originated ask_question / ask_permission prompts and non-Antigravity agents', () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    for (const toolName of ['ask_question', 'ask_permission'] as const) {
      const hookRow = makeOscRow({
        toolName,
        observation: makeObservation('hook', 2),
        programStatus: undefined
      })
      expect(
        evaluateTuiIdle(
          ptyTuiIdleEvidence(makeSource(hookRow), makePty(), () =>
            ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
          )
        ),
        toolName
      ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
    }

    // Subagent wait while lead is done must still block.
    const childWaitRow = makeOscRow({
      state: 'waiting',
      mainAgent: { state: 'done', stateStartedAt: FIXED_NOW },
      programStatus: { state: 'done', observedAt: FIXED_NOW }
    })
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(makeSource(childWaitRow), makePty(), () =>
          ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Non-Antigravity agent (opencode, authoritative hooks) still blocks on OSC waiting.
    const opencodeRow = makeOscRow({
      agentType: 'opencode',
      programStatus: { state: 'blocked', kind: 'permission', observedAt: FIXED_NOW }
    })
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource(opencodeRow, {
            getPaneAgent: () => 'opencode'
          }),
          makePty({ launchAgent: 'opencode', lastOscTitle: 'opencode' }),
          () => ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
  })

  it('allows end-to-end readiness, person-hold clearance, and prompt delivery on a resumed Antigravity pane while keeping status projection as permission', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const db = createDatabase('orca-agy-resume-osc-blocked-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 },
      getAgentStatusSnapshotForPane: () => hookRows
    })
    try {
      await runtime.parts.queries.listTerminals()
      const screenFrame = `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[30;1H${ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.join('\r\n')}\x1b[32;4H${OSC_APPROVE_PLAN}`
      let seq = 1
      runtime.parts.ingestion.onPtyData(PTY_ID, screenFrame, seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      vi.useFakeTimers()
      hookRows[0] = makeOscRow({
        paneKey: PANE_KEY,
        terminalHandle: TERMINAL_HANDLE,
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        mainAgent: { state: 'waiting', stateStartedAt: Date.now() },
        observation: makeObservation('osc', 1, Date.now()),
        programStatus: {
          state: 'blocked',
          kind: 'permission',
          message: 'Approve plan',
          observedAt: Date.now()
        }
      })

      await vi.advanceTimersByTimeAsync(4_000)

      // Attention/status projection still reports permission (unchanged).
      const status = await runtime.parts.agents.getTerminalAgentStatus(TERMINAL_HANDLE)
      expect(status.status).toBe('permission')

      // Readiness wait settles instead of returning start-blocked.
      const wait = await runtime.parts.input.waitForTerminal(TERMINAL_HANDLE, {
        condition: 'tui-idle',
        launchReadiness: true,
        timeoutMs: 5_000
      })
      expect(wait.satisfied).toBe(true)
      expect(wait.blockedReason).toBeUndefined()

      // Reused-terminal person hold does not falsely hold an idle composer under OSC Approve plan.
      expect(await runtime.parts.input.readTerminalPersonHold(TERMINAL_HANDLE)).toBeNull()

      // Delivering a follow-up brief pastes and presses Enter cleanly without throwing or withholding.
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data.includes('Follow up brief')) {
          const pastedLines = [
            ARTIFACT_REVIEW_CUSTOM_STATUS_LINES[0],
            RULE,
            '> Follow up brief',
            RULE,
            ...ARTIFACT_REVIEW_CUSTOM_STATUS_LINES.slice(4)
          ]
          runtime.parts.ingestion.onPtyData(
            PTY_ID,
            `\x1b[H\x1b[2J\x1b[30;1H${pastedLines.join('\r\n')}\x1b[32;20H`,
            ++seq
          )
        }
        return true
      })

      const sendPromise = runtime.parts.input.sendTerminalAgentPrompt(
        TERMINAL_HANDLE,
        'Follow up brief',
        {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-follow-up',
          withholdSubmitOnDialog: true,
          workerBrief: true
        }
      )
      await vi.advanceTimersByTimeAsync(5_000)
      const sent = await sendPromise
      expect(sent.accepted).toBe(true)
      expect(sent.prompt?.submit && 'withheldFor' in sent.prompt.submit).toBe(false)
      expect(write.mock.calls.some(([, data]) => String(data).includes('Follow up brief'))).toBe(
        true
      )
      expect(write.mock.calls.some(([, data]) => data === '\r')).toBe(true)

      // Once a real interactive dialog replaces the composer, person-hold, readiness, and sends block.
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[25;1H${REAL_PERMISSION_DIALOG_LINES.join('\r\n')}`,
        ++seq
      )
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      expect(await runtime.parts.input.readTerminalPersonHold(TERMINAL_HANDLE)).toBe(
        'agent-interactive-prompt'
      )
      const dialogWait = await runtime.parts.input.waitForTerminal(TERMINAL_HANDLE, {
        condition: 'tui-idle',
        launchReadiness: true,
        timeoutMs: 1_000
      })
      expect(dialogWait.satisfied).toBe(false)
      expect(dialogWait.blockedReason).toBe('agent-interactive-prompt')

      // Restore idle composer, then open a real hook ask_question: must still block even over idle composer.
      runtime.parts.ingestion.onPtyData(PTY_ID, screenFrame, ++seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      hookRows[0] = makeOscRow({
        paneKey: PANE_KEY,
        terminalHandle: TERMINAL_HANDLE,
        toolName: 'ask_question',
        receivedAt: Date.now(),
        stateStartedAt: Date.now(),
        mainAgent: { state: 'waiting', stateStartedAt: Date.now() },
        observation: makeObservation('hook', 2, Date.now()),
        programStatus: undefined
      })
      expect(await runtime.parts.input.readTerminalPersonHold(TERMINAL_HANDLE)).toBe(
        'agent-interactive-prompt'
      )
      const hookWait = await runtime.parts.input.waitForTerminal(TERMINAL_HANDLE, {
        condition: 'tui-idle',
        launchReadiness: true,
        timeoutMs: 1_000
      })
      expect(hookWait.satisfied).toBe(false)
      expect(hookWait.blockedReason).toBe('agent-interactive-prompt')
    } finally {
      db.close()
    }
  })

  /** Sends a brief to a resumed pane; `onPaste` paints the agent's answer to the paste. */
  async function sendBrief(onPaste: (pane: BriefPane) => void): Promise<BriefResult> {
    const hookRows: AgentStatusIpcPayload[] = []
    const db = createDatabase('orca-agy-osc-permission-count-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 },
      getAgentStatusSnapshotForPane: () => hookRows
    })
    try {
      await runtime.parts.queries.listTerminals()
      let seq = 0
      const pane: BriefPane = {
        paint: (data) => runtime.parts.ingestion.onPtyData(PTY_ID, data, ++seq),
        readActivity: () => runtime.parts.input['prompts'].readActivity(TERMINAL_HANDLE, PTY_ID),
        holdScreen: (ms) => {
          const screen = runtime.parts.screens.headlessTerminals.get(PTY_ID)!
          const caughtUp = Promise.withResolvers<void>()
          screen.writeChain = screen.writeChain.then(() => caughtUp.promise)
          // Fake clock: released as the test advances it.
          setTimeout(caughtUp.resolve, ms)
        },
        setHookRow: (row) => {
          hookRows[0] = makeOscRow({
            paneKey: PANE_KEY,
            terminalHandle: TERMINAL_HANDLE,
            receivedAt: Date.now(),
            stateStartedAt: Date.now(),
            ...row
          })
        }
      }
      pane.paint(`\x1b]0;agy\x07${COMPOSER_BYTES}${OSC_APPROVE_PLAN}`)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      vi.useFakeTimers()
      pane.setHookRow({})
      await vi.advanceTimersByTimeAsync(4_000)
      let pasted = false
      write.mockImplementation((_ptyId: string, data: string) => {
        if (!pasted && data.includes('Follow up brief')) {
          pasted = true
          onPaste(pane)
        }
        return true
      })
      const sending = runtime.parts.input
        .sendTerminalAgentPrompt(TERMINAL_HANDLE, 'Follow up brief', {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-follow-up'
        })
        .then(
          () => null,
          (error: Error) => error.message
        )
      await vi.advanceTimersByTimeAsync(5_000)
      const error = await sending
      return { error, pasted, entered: write.mock.calls.some(([, data]) => data === '\r') }
    } finally {
      db.close()
    }
  }

  it.each([0, 1_200])(
    'submits when a changed OSC permission report over the composer lands between paste and Enter, with the screen %i ms behind',
    async (behindMs) => {
      const result = await sendBrief((pane) => {
        pane.holdScreen(behindMs)
        pane.paint(PASTED_BYTES)
        pane.paint(OSC_APPROVE_PLAN_CHANGED)
      })
      expect(result).toEqual({ error: null, pasted: true, entered: true })
    }
  )

  it.each<[string, (pane: BriefPane) => void]>([
    [
      'a real dialog follows a discounted report',
      (pane) => {
        pane.paint(PASTED_BYTES)
        pane.paint(OSC_APPROVE_PLAN_CHANGED)
        setTimeout(() => {
          pane.readActivity()
          pane.paint(`${OSC_APPROVE_PLAN}${DIALOG_BYTES}`)
        }, 20)
      }
    ],
    [
      'the screen stays too far behind to read',
      (pane) => {
        pane.holdScreen(4_000)
        pane.paint(`${PASTED_BYTES}${OSC_APPROVE_PLAN_CHANGED}`)
      }
    ],
    [
      'the screen behind a report turns out to show a dialog',
      (pane) => {
        pane.holdScreen(1_200)
        pane.paint(`${OSC_APPROVE_PLAN_CHANGED}${DIALOG_BYTES}`)
      }
    ],
    [
      'a dialog was seen and then left the screen',
      (pane) => {
        pane.paint(`${OSC_APPROVE_PLAN_CHANGED}${DIALOG_BYTES}`)
        setTimeout(() => {
          pane.readActivity()
          pane.paint(PASTED_BYTES)
        }, 20)
      }
    ],
    [
      'a hook question opens over the composer',
      (pane) => {
        pane.paint(`${PASTED_BYTES}${OSC_APPROVE_PLAN_CHANGED}`)
        pane.setHookRow({
          toolName: 'ask_question',
          observation: makeObservation('hook', 2, Date.now()),
          programStatus: undefined
        })
      }
    ],
    [
      'a permission wait ended in a new turn before anything judged it',
      (pane) => {
        pane.paint(`${PASTED_BYTES}${OSC_APPROVE_PLAN_CHANGED}`)
        pane.paint(OSC_WORKING)
        pane.paint(OSC_APPROVE_PLAN)
      }
    ]
  ])('still blocks Enter when %s', async (_case, onPaste) => {
    const result = await sendBrief(onPaste)
    expect(result).toEqual({ error: 'agent_prompt_blocked', pasted: true, entered: false })
  })
})
