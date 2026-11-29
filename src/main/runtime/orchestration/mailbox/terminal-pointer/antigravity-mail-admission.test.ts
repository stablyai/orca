import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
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

function composer(prompt = '>', footer = '? for shortcuts'): string {
  return `\x1b[H\x1b[2J\x1b]0;Inspect queued mail\x07\x1b[21;1H────────────\r\n${prompt}\r\n────────────\r\n${footer}\x1b[22;2H`
}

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
