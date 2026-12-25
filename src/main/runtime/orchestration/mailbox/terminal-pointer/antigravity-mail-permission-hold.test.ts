import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import type { PtyProviderBufferSnapshot } from '../../../../providers/pty/provider-contract'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { isAntigravityScreenInputVeto } from '../../../terminal/wait/antigravity-readiness-screen'
import { terminalDeliveryRefusal } from '../../../terminal/wait/terminal-delivery-refusal'
import { evaluateTuiIdle } from '../../../terminal/wait/tui-idle-evidence'
import {
  ptyTuiIdleEvidence,
  type TuiIdleEvidenceSource
} from '../../../terminal/wait/tui-idle-evidence-source'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  registerSecondPane,
  SECOND_PANE_KEY,
  SECOND_PTY_ID,
  SECOND_TERMINAL_HANDLE,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(60)

function composer(title = 'agy', text = ''): string {
  const lines = text ? text.split('\n') : ['']
  const first = lines[0] ? `> ${lines[0]}` : '>'
  const rest = lines.slice(1).map((line) => `  ${line}`)
  const body = [first, ...rest].join('\r\n')
  const cursorRow = 22 + rest.length
  const cursorCol = rest.length > 0 ? (rest.at(-1)?.length ?? 0) + 1 : first.length + 1
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${body}\r\n${RULE}\r\n? for shortcuts\x1b[${cursorRow};${cursorCol}H`
}

function claudeComposer(text = '', title = '✳ Claude Code'): string {
  const first = text ? `❯ ${text}` : '❯ '
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${first}\r\n${RULE}\x1b[22;${first.length + 1}H`
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

const STANDARD_PROMPT_ROWS = [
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

const STANDING_ONLY_PROMPT_ROWS = [
  'Command',
  RULE,
  'Run this command?',
  "> 1. Yes, and always allow 'echo' in this conversation",
  '  2. Yes, use Auto mode until you exit',
  '  ↑/↓ Navigate',
  'esc to cancel'
]

function promptFrame(rows: readonly string[] = STANDARD_PROMPT_ROWS, title = 'agy'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[20;1H${rows.join('\r\n')}`
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

describe('Antigravity mail wake permission hold (#56897)', () => {
  it('blocks pre-write staging on standard and standing-only agy permission prompts without typing digit 1, then delivers once cleared', async () => {
    for (const [label, rows] of [
      ['standard', STANDARD_PROMPT_ROWS],
      ['standing-only', STANDING_ONLY_PROMPT_ROWS]
    ] as const) {
      vi.useFakeTimers()
      const db = createDatabase(`orca-agy-perm-prewrite-${label}-`)
      const { runtime, write } = await createRuntime(db, {
        launchAgent: 'antigravity',
        foregroundProcess: 'agy',
        size: { cols: 120, rows: 40 }
      })
      try {
        await runtime.listTerminals()
        runtime.onPtyData(PTY_ID, composer(), 1)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        runtime.onPtyData(PTY_ID, promptFrame(rows), 2)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, `Permission pre-write hold (${label})`)
        const message = insertDirectRunMessage(db, run.id, 'Approved: ok')
        runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
        expect(write).not.toHaveBeenCalled()
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

        runtime.onPtyData(PTY_ID, composer(), 3)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(1)
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } finally {
        db.close()
      }
    }
  })

  it('catches up lagging writes before Enter, defers without pressing Enter into a prompt, and resumes via recheck on a title-silent agy pane', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-perm-preenter-liveness-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Prompt opens after wake staged')
      const message = insertDirectRunMessage(db, run.id, 'Approved: ok')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      // Wake text was staged, Enter timer (500 ms) has not fired yet.
      expect(write.mock.calls.filter(([, payload]) => isMailboxPointer(payload))).toHaveLength(1)
      expect(enterCount(write)).toBe(0)

      // Prompt arrives right before Enter without awaiting writeChain (tests caught-up pre-Enter check)
      // and without changing the terminal title.
      runtime.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS), 2)
      await vi.advanceTimersByTimeAsync(10_000)

      // Enter must remain withheld while the prompt stays open.
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      // Prompt clears back to the composer still holding the staged pointer with NO title change
      // (no observeAgentIdle edge): the armed delivery recheck must resume the deferred Enter
      // without typing a duplicate wake, and agy clears its composer when Enter lands.
      const staged = stagedPointerText(write)
      let seq = 3
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          runtime.onPtyData(PTY_ID, composer(), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, composer('agy', staged), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('fails closed pre-write when the agy headless screen lags behind outputSequence, then recovers once caught up', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-perm-lag-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Lagging agy emulator')
      const message = insertDirectRunMessage(db, run.id, 'Do not type digit 1 while lagging')

      // Deliver chunk into runtime without letting headless writeChain drain yet.
      runtime.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS), 2)
      // Synchronously invoke delivery while headless outputSequence lags behind ptyOutputSequence.
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

      expect(write).not.toHaveBeenCalled()
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'unsettled' })
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      // After writeChain drains, the prompt itself holds delivery as 'prompt'.
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(write).not.toHaveBeenCalled()
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })

      // Clearing the prompt lets delivery proceed cleanly.
      runtime.onPtyData(PTY_ID, composer(), 3)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('fails closed pre-write and pre-Enter on a reattached primary-screen provider-preferred agy pane without a cached frame, then recovers when a provider frame lands', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-provider-primary-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    let providerSnapshot: PtyProviderBufferSnapshot | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test write mock matches PtyController.write.
    const rawWrite = write as unknown as (ptyId: string, data: string) => boolean
    runtime.setPtyController({
      write: rawWrite,
      writeWithSettlement: settledWriteStub(rawWrite),
      kill: vi.fn(),
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 }),
      requestRepaint: async () => true,
      serializeProviderBuffer: vi.fn(async () => providerSnapshot)
    })
    try {
      await runtime.listTerminals()
      const outputSeq = runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      // Mark pane as reattached primary-screen provider-preferred with NO cached provider frame.
      const primaryTracker = new TerminalKittyKeyboardModeTracker()
      primaryTracker.scan('\x1b[?1049l')
      runtime['providerSnapshotPreferredPtys'].add(PTY_ID)
      runtime['providerModeTrackersByPtyId'].set(PTY_ID, primaryTracker)
      runtime['terminalScreens']['providerFrames'].delete(PTY_ID)

      // 1. Pre-write fail-closed: provider returns null initially, so no wake text or '1' is typed.
      const run = createBoundRun(db, 'Reattached primary-screen agy')
      const first = insertDirectRunMessage(db, run.id, 'Hold while provider frame unavailable')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(write).not.toHaveBeenCalled()
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'restoring' })
      expect(db.getMessageById(first.id)?.delivered_at).toBeNull()

      // Provider returns a snapshot showing an open permission prompt -> still held, now as 'prompt'.
      providerSnapshot = {
        data: '',
        cols: 120,
        rows: 40,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: [...STANDARD_PROMPT_ROWS] }
      }
      runtime['terminalScreens']['providerRetryAt'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(write).not.toHaveBeenCalled()
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })

      // Provider returns a clean composer frame -> pre-write succeeds and stages pointer text.
      providerSnapshot = {
        data: '',
        cols: 120,
        rows: 40,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: [RULE, '>', RULE, '? for shortcuts'] }
      }
      runtime['terminalScreens']['providerFrames'].delete(PTY_ID)
      runtime['terminalScreens']['providerRetryAt'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(2_100)
      expect(pointerCount(write)).toBe(1)

      // 2. Pre-Enter fail-closed: before Enter fires, invalidate cached provider frame and make
      // provider return null. TerminalScreens.readVisible would have returned synthetic { lines: [] }.
      providerSnapshot = null
      runtime['terminalScreens']['providerFrames'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(first.id)?.delivered_at).toBeNull()

      // Once provider supplies a non-blank frame still showing the staged pointer in the composer,
      // deferred Enter resumes via recheck without typing a duplicate wake.
      const staged = stagedPointerText(write)
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          providerSnapshot = {
            data: '',
            cols: 120,
            rows: 40,
            seq: outputSeq,
            source: 'headless',
            alternateScreen: false,
            visibleProjection: { lines: [RULE, '>', RULE, '? for shortcuts'] }
          }
          runtime['terminalScreens']['providerFrames'].delete(PTY_ID)
        }
        return true
      })
      providerSnapshot = {
        data: '',
        cols: 120,
        rows: 40,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: [RULE, `> ${staged}`, RULE, '? for shortcuts'] }
      }
      runtime['terminalScreens']['providerRetryAt'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(first.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('blocks mail delivery in O(1) while terminalWorkerApprovals holds an open approval on the pane, then delivers once closed', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-approval-hold-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = db.createRun({
        objective: 'Escalated agy approval hold',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const task = db.createTask({ runId: run.id, spec: 'run command' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: TERMINAL_HANDLE,
        assigneePaneKey: PANE_KEY,
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      })

      const now = Date.now()
      const agyHookRow: AgentStatusIpcPayload = {
        paneKey: PANE_KEY,
        connectionId: null,
        agentType: 'antigravity',
        state: 'waiting',
        prompt: '',
        receivedAt: now,
        stateStartedAt: now
      }
      vi.spyOn(runtime.agentTransitions, 'latestRow').mockReturnValue(agyHookRow)

      const openApproval = await runtime.terminalWorkerApprovals.takeOpenApproval(
        PANE_KEY,
        dispatch.id
      )
      expect(openApproval).not.toBeNull()
      expect(runtime.terminalWorkerApprovals.hasOpenApproval(PANE_KEY)).toBe(true)

      const message = db.insertMessage({
        from: 'term_coordinator',
        to: `dispatch:${dispatch.id}`,
        subject: 'Approved: ok',
        type: 'status',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })

      // Even before the 500ms hold watcher clears, the open approval holds delivery as 'prompt'
      // regardless of screen state.
      runtime.onPtyData(PTY_ID, composer(), 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      runtime.deliverPendingMessagesForHandle(`dispatch:${dispatch.id}`)
      expect(runtime.readTerminalMailHold(`dispatch:${dispatch.id}`)).toEqual({ kind: 'prompt' })
      expect(write).not.toHaveBeenCalled()
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      // Once the approval hold closes (watcher sees clean composer), delivery completes.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(runtime.terminalWorkerApprovals.hasOpenApproval(PANE_KEY)).toBe(false)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('vetoes agy screen input during standard and standing-only permission prompts across tui-idle and working verdicts', () => {
    expect(
      isAntigravityScreenInputVeto({ lines: STANDARD_PROMPT_ROWS, alternateScreen: false })
    ).toBe(true)
    expect(
      isAntigravityScreenInputVeto({ lines: STANDING_ONLY_PROMPT_ROWS, alternateScreen: false })
    ).toBe(true)
    expect(
      isAntigravityScreenInputVeto({
        lines: [RULE, '>', RULE, '? for shortcuts'],
        alternateScreen: false
      })
    ).toBe(false)

    const now = 1_700_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const pty: RuntimePtyWorktreeRecord = {
      ptyId: 'pty-agy-veto',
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
      lastOscTitleEpochMs: now,
      managementTitle: null,
      managementTitleAt: null,
      controllerTitle: null,
      title: null,
      titleUpdatedAt: null,
      lastOutputAt: now - 5_000,
      tailBuffer: EMPTY_TAIL_LINE_RING,
      tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
      tailTranscriptChars: 0,
      tailPartialLine: '',
      tailPendingAnsi: '',
      tailRedrawCursor: null,
      tailTruncated: false,
      tailLinesTotal: 0,
      tailPreview: null,
      waitBlockedAt: null
    }
    const source: TuiIdleEvidenceSource = {
      quiescenceMs: 3_000,
      getAdoptedPtyIdleStatus: () => null,
      getPaneAgent: () => 'antigravity',
      getFirstPartyAgentStatus: () => ({ state: 'done', updatedAt: now, programAtRest: true }),
      readScreenLines: () => STANDARD_PROMPT_ROWS,
      readRuledScreen: () => ({ lines: STANDARD_PROMPT_ROWS, alternateScreen: false }),
      readCaughtUpRuledScreen: () => ({ lines: STANDARD_PROMPT_ROWS, alternateScreen: false })
    }
    const evidence = ptyTuiIdleEvidence(source, pty, () => STANDARD_PROMPT_ROWS.join('\n'))
    expect(evaluateTuiIdle(evidence)).toEqual({ kind: 'pending', quietForeground: 'closed' })
    expect(
      terminalDeliveryRefusal({
        verdict: { kind: 'working' },
        recognizedAgent: true,
        readScreenInputVeto: evidence.readScreenInputVeto
      })
    ).toEqual({ kind: 'overlay' })
  })

  it('holds a deferred Enter across an idle title edge while the user is actively typing, then submits once typing settles', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-idle-typing-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer('agy'), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred Enter idle-title typing hold')
      const message = insertDirectRunMessage(db, run.id, 'Wait for typing')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      // Open a permission prompt before Enter fires so the flight defers its Enter.
      runtime.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS, 'agy'), 2)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Clear prompt back to the staged pointer and clear any prior recheck timer, then record a
      // live keystroke (e.g. dismissing the prompt) right before an idle title hits observeAgentIdle.
      const staged = stagedPointerText(write)
      let seq = 4
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          runtime.onPtyData(PTY_ID, composer('agy'), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, composer('agy', staged), 3)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      runtime['deliveryRecheck'].clear(PTY_ID)
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'draft text')
      runtime.onPtyData(PTY_ID, '\x1b]0;✳ agy\x07', 4)
      await vi.advanceTimersByTimeAsync(1_000)

      // observeAgentIdle must hold during active typing (< 1500 ms) and re-arm delivery recheck.
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(true)

      // Once active typing settles, the re-armed delivery recheck confirms the staged pointer still
      // owns the composer and submits Enter without another title edge.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(false)
    } finally {
      db.close()
    }
  })

  it('keeps delivery recheck armed while a parked Enter sees neutral status, and submits once the pane takes input again', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-neutral-recheck-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'claude',
      foregroundProcess: 'claude',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      let seq = 1
      write.mockImplementation((_ptyId: string, data: string) => {
        if (isMailboxPointer(data)) {
          runtime.onPtyData(PTY_ID, claudeComposer(data.trim()), ++seq)
        } else if (data === '\r') {
          runtime.onPtyData(PTY_ID, claudeComposer(''), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, claudeComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred Enter neutral status recheck')
      const message = insertDirectRunMessage(db, run.id, 'Hold while neutral')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      // Pane status becomes neutral (null) before the 500 ms Enter timer fires so Enter parks.
      const pty = runtime['ptysById'].get(PTY_ID)
      expect(pty).toBeDefined()
      pty!.lastAgentStatus = null
      pty!.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(6_000)

      // Recheck fired multiple times while neutral: Enter stays withheld and recheck stays armed.
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(true)

      // Pane resumes taking input without a new title edge; the armed recheck submits Enter and clears itself.
      pty!.lastAgentStatus = 'idle'
      await vi.advanceTimersByTimeAsync(2_500)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(false)
    } finally {
      db.close()
    }
  })

  it('releases a blocked owner deferred Enter on mailbox handover without clearing the new owner watermark', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-handover-unblock-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await registerSecondPane(runtime)
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer('agy'), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      runtime.onPtyData(
        SECOND_PTY_ID,
        `\x1b[H\x1b[2J\x1b]0;Codex done\x07\x1b[21;1H${RULE}\r\n>\r\n${RULE}\r\n? for shortcuts`,
        1
      )
      await runtime.serializeMainTerminalBuffer(SECOND_PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Handover while old owner Enter is deferred')
      const mailbox = `run:${run.id}`
      const message = insertDirectRunMessage(db, run.id, 'Deliver after handover')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(
        write.mock.calls.filter(([id, payload]) => id === PTY_ID && isMailboxPointer(payload))
      ).toHaveLength(1)
      expect(enterCount(write)).toBe(0)

      // Block PTY A with an open permission prompt and neutral status so its Enter defers.
      runtime.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS, 'agy'), 2)
      const ptyA = runtime['ptysById'].get(PTY_ID)
      expect(ptyA).toBeDefined()
      ptyA!.lastAgentStatus = null
      ptyA!.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)

      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(true)
      expect(enterCount(write)).toBe(0)

      // Hand mailbox M over to PTY B while PTY A remains blocked (not taking input).
      db.bindRun({
        runId: run.id,
        coordinatorHandle: SECOND_TERMINAL_HANDLE,
        coordinatorPaneKey: SECOND_PANE_KEY
      })

      // Direct delivery on PTY B immediately releases PTY A's stale deferred flight/watermark and stages on PTY B.
      runtime.deliverPendingMessagesForHandle(mailbox)
      await vi.advanceTimersByTimeAsync(100)

      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(false)
      expect(
        write.mock.calls.filter(
          ([id, payload]) => id === SECOND_PTY_ID && isMailboxPointer(payload)
        )
      ).toHaveLength(1)
      expect(
        runtime['orchestrationMailboxPointerDelivery']['state'].hasActiveWatermark(mailbox)
      ).toBe(true)

      // Retiring PTY A or attempting a stale watermark clear for PTY A must NOT clear PTY B's active watermark.
      const state = runtime['orchestrationMailboxPointerDelivery']['state']
      expect(state.clearWatermark(mailbox, message.sequence, PTY_ID)).toBe(false)
      runtime['orchestrationMailboxPointerDelivery'].retirePty(PTY_ID)
      expect(state.hasActiveWatermark(mailbox)).toBe(true)

      // PTY B submits Enter cleanly; PTY A never receives Enter.
      await vi.advanceTimersByTimeAsync(4_000)
      expect(
        write.mock.calls.filter(([id, payload]) => id === SECOND_PTY_ID && payload === '\r')
      ).toHaveLength(1)
      expect(
        write.mock.calls.filter(([id, payload]) => id === PTY_ID && payload === '\r')
      ).toHaveLength(0)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('redrives a handed-over mailbox when the old owner recheck runs while not taking input', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-handover-recheck-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'claude',
      foregroundProcess: 'claude',
      size: { cols: 120, rows: 40 }
    })
    try {
      await registerSecondPane(runtime)
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, '\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[21;1H❯ ', 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      runtime.onPtyData(SECOND_PTY_ID, '\x1b[H\x1b[2J\x1b]0;Codex done\x07\x1b[21;1H❯ ', 1)
      await runtime.serializeMainTerminalBuffer(SECOND_PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Handover redriven from neutral old owner recheck')
      const message = insertDirectRunMessage(db, run.id, 'Redrive via recheck')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      const ptyA = runtime['ptysById'].get(PTY_ID)
      expect(ptyA).toBeDefined()
      ptyA!.lastAgentStatus = null
      ptyA!.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)

      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(true)
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(true)

      // Handover without any explicit deliver call for PTY B: PTY A's recheck must release and redrive PTY B.
      db.bindRun({
        runId: run.id,
        coordinatorHandle: SECOND_TERMINAL_HANDLE,
        coordinatorPaneKey: SECOND_PANE_KEY
      })
      await vi.advanceTimersByTimeAsync(6_000)

      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(false)
      expect(runtime['deliveryRecheck']['timersByPtyId'].has(PTY_ID)).toBe(false)
      expect(
        write.mock.calls.filter(
          ([id, payload]) => id === SECOND_PTY_ID && isMailboxPointer(payload)
        )
      ).toHaveLength(1)
      expect(
        write.mock.calls.filter(([id, payload]) => id === SECOND_PTY_ID && payload === '\r')
      ).toHaveLength(1)
      expect(
        write.mock.calls.filter(([id, payload]) => id === PTY_ID && payload === '\r')
      ).toHaveLength(0)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })
})
