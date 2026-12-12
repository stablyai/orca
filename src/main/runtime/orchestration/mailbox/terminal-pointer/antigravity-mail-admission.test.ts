import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { antigravityComposerHoldsDraft } from '../../../../../shared/terminal/input/antigravity-composer'
import { AntigravityDiscoveryRetries } from '../../../terminal/wait/antigravity-mail-readiness'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

const FIXTURES_DIR = join(__dirname, '../../../__fixtures__')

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

function composer(prompt = '>', footer = '? for shortcuts', title = 'Inspect queued mail'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H────────────\r\n${prompt}\r\n────────────\r\n${footer}\x1b[22;2H`
}

it.skipIf(process.platform === 'win32').each([
  ['status and title with shell', 'Antigravity Ready', true, 'zsh', false],
  ['title alone with shell', 'Antigravity Ready', false, 'zsh', false],
  ['status alone with shell', 'Inspect queued mail', true, 'zsh', false],
  ['status and title with agy', 'Antigravity Ready', true, 'agy', false],
  ['status and title with node', 'Antigravity Ready', true, 'node', false],
  ['status and title with claude', 'Antigravity Ready', true, 'claude', false],
  ['remote status alone with shell', 'Inspect queued mail', true, 'zsh', true],
  ['remote status alone with agy', 'Inspect queued mail', true, 'agy', true]
] as const)(
  'checks the foreground before mailing a manually started agent: %s',
  async (_case, title, reportStatus, foregroundProcess, remoteLegacy) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-manual-ready-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: null,
      ...(remoteLegacy ? { connectionId: 'ssh-test' } : {}),
      size: { cols: 80, rows: 24 }
    })
    let observationAvailable = !remoteLegacy
    let foregroundVisible = false
    const inspectProcess = vi.fn(async (ptyId: string) => ({
      foregroundProcess,
      hasChildProcesses: foregroundProcess !== 'zsh',
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: 'mailbox-incarnation',
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: foregroundProcess === 'zsh' ? ('shell' as const) : ('non-shell' as const),
        processName: foregroundProcess
      }
    }))
    runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => (foregroundVisible ? foregroundProcess : null),
      supportsForegroundObservation: () => observationAvailable,
      inspectProcess,
      getSize: () => ({ cols: 80, rows: 24 })
    })
    try {
      await runtime.listTerminals()
      expect(runtime['mailForegroundShellProbe'](PTY_ID)).toBeNull()
      runtime.onPtyData(
        PTY_ID,
        `${reportStatus ? '\x1b]7501;state=done:app=antigravity\x07' : ''}${composer('>', '? for shortcuts', title)}`,
        1
      )
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()
      if (reportStatus) {
        expect(runtime.idleEvidenceSource.getFirstPartyAgentStatus(PTY_ID)).toMatchObject({
          state: 'done'
        })
      } else {
        expect(runtime.idleEvidenceSource.getFirstPartyAgentStatus(PTY_ID)).toBeNull()
      }
      observationAvailable = false
      if (!remoteLegacy) {
        expect(runtime['mailForegroundShellProbe'](PTY_ID)).toBeNull()
      }
      observationAvailable = !remoteLegacy
      foregroundVisible = remoteLegacy
      const run = createBoundRun(db, 'Manual agent with ready status')
      const message = insertDirectRunMessage(db, run.id, 'Deliver only to the agent')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      if (foregroundProcess === 'zsh') {
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
        expect(write).not.toHaveBeenCalled()
      } else {
        expect(pointerCount(write)).toBe(1)
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      }
      expect(inspectProcess).toHaveBeenCalled()
    } finally {
      db.close()
    }
  }
)

it('only admits an Antigravity ready screen without title status', async () => {
  for (const agent of ['claude', 'codex', 'antigravity'] as const) {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-mail-admission-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: agent,
      foregroundProcess: agent === 'antigravity' ? 'agy' : agent,
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Statusless terminal')
      const message = insertDirectRunMessage(db, run.id, 'Read this while idle')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      if (agent === 'antigravity') {
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
        expect(pointerCount(write)).toBe(1)
        expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      } else {
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
        expect(pointerCount(write)).toBe(0)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
      }
    } finally {
      db.close()
    }
  }
})

it('retries statusless agy mail until its own empty, quiet composer returns', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-retry-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    const run = createBoundRun(db, 'Wait for the agy composer')
    const first = insertDirectRunMessage(db, run.id, 'First mail')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

    runtime.onPtyData(PTY_ID, composer('> draft'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    const second = insertDirectRunMessage(db, run.id, 'Second mail')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    runtime.onPtyData(PTY_ID, composer('> Select a model', 'enter to select'), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(first.id)?.delivered_at).toBeNull()
    expect(db.getMessageById(second.id)?.delivered_at).toBeNull()

    // No new send or status title: only the pending-mail recheck can see readiness settle.
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    expect(pointerCount(write)).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(db.getMessageById(first.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(second.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('keeps reserved mail out of agy readiness preparation', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-reserved-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Reserved mail')
    const mail = insertDirectRunMessage(db, run.id, 'Deliver this status')
    const reserved = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Reserved for another consumer',
      type: 'question',
      runId: run.id,
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(mail.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('does not admit a retained agy ready screen until its process repaints', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-stale-screen-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    runtime.startReattachedOutputClock(PTY_ID)
    const run = createBoundRun(db, 'A reattached agent')
    const message = insertDirectRunMessage(db, run.id, 'Do not type into stale paint')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('delivers queued mail to an idle agy terminal showing two background tasks without title status', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-bg-tasks-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    const fixture = readFileSync(
      join(FIXTURES_DIR, 'antigravity-1-4-11-ready-two-background-tasks.txt'),
      'utf8'
    )
    runtime.onPtyData(PTY_ID, `${fixture}\x1b]0;Preview servers\x07`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Background tasks idle agy')
    const first = insertDirectRunMessage(db, run.id, 'Question with background tasks')
    const second = insertDirectRunMessage(db, run.id, 'Handoff with background tasks')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(first.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(second.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
  } finally {
    db.close()
  }
})

it('holds queued notices while the user types or leaves an unsent draft in an agy composer', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-draft-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    // Live idle agy (e.g. OSC 7501 / shell title already verified idle).
    runtime.onPtyData(PTY_ID, `\x1b]0;agy\x07${composer()}`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Typing mid-word into agy')
    const message = insertDirectRunMessage(db, run.id, 'Do not split user typing')

    // User presses first keystroke `h` before the terminal echoes or the emulator catches up.
    runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'h')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)

    // Terminal echoes `> h` (unsent draft); hold must persist past the brief typing window.
    runtime.onPtyData(
      PTY_ID,
      '\x1b[H\x1b[2J\x1b[21;1H────────────\r\n> h\r\n────────────\r\nGemini 3.8 Flash · low\x1b[22;4H',
      2
    )
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

    // Clearing the draft lets the recheck flush the queued notice cleanly.
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('detects drafts only on captured Antigravity draft fixtures', async () => {
  const cases = [
    ['antigravity-1-4-11-draft-with-background-task.txt', true],
    ['antigravity-plan-hint-as-draft-127.txt', true],
    ['antigravity-1-4-11-ready-two-background-tasks.txt', false],
    ['antigravity-1-2-14-turn-ended.txt', false],
    ['antigravity-dialog-model-picker.txt', false]
  ] as const
  for (const [file, expected] of cases) {
    const emulator = new HeadlessEmulator({ cols: 120, rows: 40, scrollback: 200 })
    try {
      await emulator.write(readFileSync(join(FIXTURES_DIR, file), 'utf8'))
      const context = emulator.getCursorLineContext()
      expect(context ? antigravityComposerHoldsDraft(context) : false, file).toBe(expected)
    } finally {
      emulator.dispose()
    }
  }
})

it('holds statusless agy mail behind an announcement banner until dismissed', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-banner-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    const banner =
      '\x1b[H\x1b[2J\x1b]0;Inspect queued mail\x07\x1b[19;1H┃ Introducing Gemini 4 Neon\r\n┃ esc to dismiss\r\n────────────\r\n>\r\n────────────\r\n? for shortcuts\x1b[22;2H'
    runtime.onPtyData(PTY_ID, banner, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Announcement banner hold')
    const message = insertDirectRunMessage(db, run.id, 'Wait until banner dismissed')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

    runtime.onPtyData(PTY_ID, composer(), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('discovers manually started agy in a shell while keeping plain shells unverified', async () => {
  for (const foregroundProcess of ['zsh', 'agy'] as const) {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-manual-shell-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: null,
      foregroundProcess,
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, `Manual ${foregroundProcess}`)
      const status = insertDirectRunMessage(db, run.id, 'Deliver status')
      const reserved = db.insertMessage({
        from: 'term_worker',
        to: `run:${run.id}`,
        subject: 'Reserved question',
        type: 'question',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
      await vi.advanceTimersByTimeAsync(10_000)

      if (foregroundProcess === 'agy') {
        expect(db.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
        expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
        expect(pointerCount(write)).toBe(1)
      } else {
        expect(db.getMessageById(status.id)?.delivered_at).toBeNull()
        expect(pointerCount(write)).toBe(0)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
      }
    } finally {
      db.close()
    }
  }
})

it('retries inconclusive manual agy discovery and bounds plain-shell probes', async () => {
  vi.useFakeTimers()
  let agyReads = 0
  const agyDb = createDatabase('orca-agy-discovery-retry-')
  const agyHarness = await createRuntime(agyDb, {
    launchAgent: null,
    foregroundProcess: async () => {
      agyReads += 1
      if (agyReads === 1) {
        throw new Error('transient foreground read failure')
      }
      return 'agy'
    },
    size: { cols: 80, rows: 24 }
  })
  try {
    await agyHarness.runtime.listTerminals()
    agyHarness.runtime.onPtyData(PTY_ID, composer(), 1)
    await agyHarness.runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(agyDb, 'Inconclusive discovery recovery')
    const status = insertDirectRunMessage(agyDb, run.id, 'Deliver after retry')
    const reserved = agyDb.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Reserved question across discovery retry',
      type: 'question',
      runId: run.id,
      deliveryContract: 'current_delivery'
    })
    agyHarness.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
    await vi.advanceTimersByTimeAsync(10_000)

    // 1 failed discovery + 1 successful discovery retry + 1 pre-write foregroundShellProbe.
    expect(agyReads).toBe(3)
    expect(agyDb.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
    expect(agyDb.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(pointerCount(agyHarness.write)).toBe(1)
  } finally {
    agyDb.close()
  }

  let shellReads = 0
  const shellDb = createDatabase('orca-agy-discovery-bound-')
  const shellHarness = await createRuntime(shellDb, {
    launchAgent: null,
    foregroundProcess: async () => {
      shellReads += 1
      return 'zsh'
    },
    size: { cols: 80, rows: 24 }
  })
  try {
    await shellHarness.runtime.listTerminals()
    shellHarness.runtime.onPtyData(PTY_ID, composer(), 1)
    await shellHarness.runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(shellDb, 'Plain shell discovery bound')
    insertDirectRunMessage(shellDb, run.id, 'Never deliver to plain shell')
    shellHarness.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(shellReads).toBe(3)
    expect(pointerCount(shellHarness.write)).toBe(0)
  } finally {
    shellDb.close()
  }
})

it('preserves reserved mail across delayed rechecks after a draft clears', async () => {
  for (const mode of ['statusless', 'live-idle'] as const) {
    vi.useFakeTimers()
    const db = createDatabase(`orca-agy-reserved-draft-${mode}-`)
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      const title = mode === 'live-idle' ? 'agy' : 'Inspect queued mail'
      runtime.onPtyData(PTY_ID, composer('> draft', '? for shortcuts', title), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      if (mode === 'live-idle') {
        runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'draft')
      }

      const run = createBoundRun(db, `Reserved behind draft (${mode})`)
      const status = insertDirectRunMessage(db, run.id, 'Deliver once draft clears')
      const reserved = db.insertMessage({
        from: 'term_worker',
        to: `run:${run.id}`,
        subject: 'Reserved question held behind draft',
        type: 'question',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(pointerCount(write)).toBe(0)
      expect(db.getMessageById(status.id)?.delivered_at).toBeNull()
      expect(db.getMessageById(reserved.id)?.delivered_at).toBeNull()

      // Clear the draft and let only the delayed recheck fire — reserved question must stay held.
      runtime.onPtyData(PTY_ID, composer('>', '? for shortcuts', title), 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(db.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
      expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
      expect(pointerCount(write)).toBe(1)
      expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    } finally {
      db.close()
    }
  }
})

it('scopes delayed reservations to their own mailbox when one terminal coordinates two runs', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-scoped-reservations-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer('> draft'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const runA = createBoundRun(db, 'Run A with reserved question')
    const runB = createBoundRun(db, 'Run B with unreserved question')
    const statusA = db.insertMessage({
      from: 'term_worker_a',
      to: `run:${runA.id}`,
      subject: 'Run A status',
      type: 'status',
      runId: runA.id,
      deliveryContract: 'current_delivery'
    })
    const reservedQuestionA = db.insertMessage({
      from: 'term_worker_a',
      to: `run:${runA.id}`,
      subject: 'Run A reserved question',
      type: 'question',
      runId: runA.id,
      deliveryContract: 'current_delivery'
    })
    const unreservedQuestionB = db.insertMessage({
      from: 'term_worker_b',
      to: `run:${runB.id}`,
      subject: 'Run B unreserved question',
      type: 'question',
      runId: runB.id,
      deliveryContract: 'current_delivery'
    })

    runtime.deliverPendingMessagesForHandle(`run:${runA.id}`, new Set(['question']))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(pointerCount(write)).toBe(0)

    runtime.onPtyData(PTY_ID, composer(), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(statusA.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(unreservedQuestionB.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(reservedQuestionA.id)).toMatchObject({ read: 0, delivered_at: null })
  } finally {
    db.close()
  }
})

it('ignores stale discovery completions after a newer attempt replaces them', () => {
  const retries = new AntigravityDiscoveryRetries()
  const firstMap = new Map([['run:a', new Set(['question'])]])
  const secondMap = new Map([['run:b', new Set(['heartbeat'])]])

  const firstToken = retries.begin(PTY_ID, true, firstMap)
  expect(firstToken).not.toBeNull()
  retries.reset(PTY_ID)
  const secondToken = retries.begin(PTY_ID, true, secondMap)
  expect(secondToken).not.toBeNull()
  expect(secondToken).not.toBe(firstToken)

  expect(retries.finish(PTY_ID, firstToken!, false)).toEqual({ stale: true })
  const outcome = retries.finish(PTY_ID, secondToken!, true)
  expect(outcome).toEqual({
    stale: false,
    shouldRetry: false,
    reservedByMailbox: new Map([['run:b', new Set(['heartbeat'])]])
  })
})

function announcementScreen(
  cardLines: readonly string[],
  prompt = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  title = 'agy'
): string {
  const body = [...cardLines, '────────────', prompt, '────────────', '? for shortcuts'].join(
    '\r\n'
  )
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[16;1H${body}\x1b[20;2H`
}

it('dismisses stacked Antigravity announcement banners with Esc so queued mail delivers on live-idle and statusless panes', async () => {
  for (const mode of ['live-idle', 'statusless'] as const) {
    vi.useFakeTimers()
    const db = createDatabase(`orca-agy-mail-dismiss-banner-${mode}-`)
    const title = mode === 'live-idle' ? 'agy' : 'Inspect queued mail'
    const frames = [
      announcementScreen(['┃ Introducing Gemini 4 Neon', '┃ esc to dismiss'], undefined, title),
      announcementScreen(
        [
          '┃ Auto is now the default agent mode',
          '┃ Press Shift+Tab to switch agent modes, or change Agent Mode in /config.',
          '┃ esc to dismiss'
        ],
        undefined,
        title
      ),
      composer('>', '? for shortcuts', title)
    ]
    let frameIndex = 0
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 100, rows: 24 }
    })
    write.mockImplementation((ptyId: string, data: string) => {
      if (ptyId === PTY_ID && data === '\x1b' && frameIndex < frames.length - 1) {
        frameIndex += 1
        runtime.onPtyData(PTY_ID, frames[frameIndex], frameIndex + 1)
      }
      return { outcome: 'accepted' as const }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, frames[0], 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, `Dismiss stacked banners (${mode})`)
      const message = insertDirectRunMessage(db, run.id, 'Deliver after banner dismiss')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

      for (let i = 0; i < 6; i += 1) {
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(2_500)
      }

      const escWrites = write.mock.calls.filter(([, payload]) => payload === '\x1b')
      expect(escWrites).toHaveLength(2)
      expect(pointerCount(write)).toBe(1)
      expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  }
})

it('dismisses the banner when the launched-agent foreground probe is inconclusive', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-dismiss-unknown-foreground-')
  const frames = [
    announcementScreen(['┃ Auto is now the default agent mode', '┃ esc to dismiss']),
    composer('>', '? for shortcuts', 'agy')
  ]
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: async () => {
      throw new Error('foreground unreadable')
    },
    size: { cols: 100, rows: 24 }
  })
  write.mockImplementation((ptyId: string, data: string) => {
    if (ptyId === PTY_ID && data === '\x1b') {
      runtime.onPtyData(PTY_ID, frames[1], 2)
    }
    return { outcome: 'accepted' as const }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, frames[0], 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Unknown foreground banner')
    const message = insertDirectRunMessage(db, run.id, 'Deliver after screen-checked dismiss')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    for (let i = 0; i < 4; i += 1) {
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(2_500)
    }

    expect(write.mock.calls.filter(([, payload]) => payload === '\x1b')).toHaveLength(1)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

const AUTO_MODE_CARD = ['┃ Auto is now the default agent mode', '┃ esc to dismiss']

function escWriteCount(write: { mock: { calls: unknown[][] } }): number {
  return write.mock.calls.filter(([, payload]) => payload === '\x1b').length
}

async function createBannerRuntime(prefix: string, foregroundProcess = 'agy') {
  const db = createDatabase(prefix)
  const harness = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess,
    size: { cols: 100, rows: 24 }
  })
  await harness.runtime.listTerminals()
  return { db, ...harness }
}

it('does not send Esc to dismiss an announcement banner over a composer draft', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-draft-')
  try {
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD, '> my draft'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Banner over a draft')
    const message = insertDirectRunMessage(db, run.id, 'Deliverable while a draft is open')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(escWriteCount(write)).toBe(0)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})

it('does not send Esc to dismiss an announcement banner for reserved-only mail', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-reserved-')
  try {
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Reserved-only mail behind a banner')
    const reserved = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Reserved question only',
      type: 'question',
      runId: run.id,
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
    await vi.advanceTimersByTimeAsync(6_000)

    expect(escWriteCount(write)).toBe(0)
    expect(db.getMessageById(reserved.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})

it('caps Esc dismissals per PTY incarnation when agy repaints the banner after each one', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-cap-')
  let sequence = 1
  write.mockImplementation((ptyId: string, data: string) => {
    if (ptyId === PTY_ID && data === '\x1b') {
      sequence += 1
      runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), sequence)
    }
    return { outcome: 'accepted' as const }
  })
  try {
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Banner that ignores Esc')
    const message = insertDirectRunMessage(db, run.id, 'Deliverable status')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    for (let i = 0; i < 10; i += 1) {
      await vi.advanceTimersByTimeAsync(2_500)
    }
    expect(escWriteCount(write)).toBe(5)

    // A fresh trigger or a quiet banner-less paint does not refill the same incarnation's budget.
    runtime.onPtyData(PTY_ID, composer('>', '? for shortcuts', 'agy'), ++sequence)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), ++sequence)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    for (let i = 0; i < 10; i += 1) {
      await vi.advanceTimersByTimeAsync(2_500)
    }
    expect(escWriteCount(write)).toBe(5)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})

it('does not send Esc to a shell in front of a stale agy banner', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-shell-', 'zsh')
  const readForeground = vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  try {
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Bare shell with stale agy banner')
    insertDirectRunMessage(db, run.id, 'Do not send Esc to shell')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(readForeground).toHaveBeenCalledWith(PTY_ID, 'antigravity')
    expect(escWriteCount(write)).toBe(0)
    expect(pointerCount(write)).toBe(0)
  } finally {
    db.close()
  }
})

it('sends one Esc for a burst of delivery passes before agy repaints', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-burst-')
  try {
    runtime.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Burst of passes behind a banner')
    const message = insertDirectRunMessage(db, run.id, 'Deliver once agy repaints')
    for (let i = 0; i < 4; i += 1) {
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(5)
    }
    expect(escWriteCount(write)).toBe(1)

    runtime.onPtyData(PTY_ID, composer('>', '? for shortcuts', 'agy'), 2)
    for (let i = 0; i < 4; i += 1) {
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(2_500)
    }
    expect(escWriteCount(write)).toBe(1)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})
