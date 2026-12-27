import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusStoreView } from '../../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const releases: (() => void)[] = []

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  releases.splice(0).forEach((release) => release())
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function kimiHookRow(eventName: string): AgentStatusIpcPayload {
  const normalized = normalizeHookPayload(
    createHookListenerState(),
    'kimi',
    {
      paneKey: PANE_KEY,
      env: 'env-kimi',
      payload: JSON.stringify({ hook_event_name: eventName, session_id: 'kimi-sess-1' })
    },
    'env-kimi'
  )!
  const receivedAt = Date.now()
  return {
    ...normalized.payload,
    paneKey: PANE_KEY,
    worktreeId: WORKTREE_ID,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt
  }
}

/** Kimi's box at the bottom of the 24-row pane, its hidden native cursor parked at the caret. */
const composer = (draft = ''): string =>
  [
    `\x1b[?25l\x1b[20;1H╭${'─'.repeat(78)}╮`,
    `\r\n│ > ${draft.padEnd(75)}│`,
    `\r\n╰${'─'.repeat(78)}╯`,
    `\x1b[21;${5 + draft.length}H`
  ].join('')

/** Kimi 2.8 after a turn: its reply's OSC 133;A ended the OSC 7501 status it had reported. */
async function kimiWorker(statusReport = '\x1b]7501;state=working:app=kimi\x1b\\') {
  vi.useFakeTimers()
  const db = createDatabase('orca-kimi-mail-')
  let row: AgentStatusIpcPayload | null = null
  const listeners: Parameters<AgentStatusStoreView['subscribeStatusRowMutations']>[0][] = []
  const store: AgentStatusStoreView = {
    getStatusSnapshot: () => (row ? [row] : []),
    getStatusSnapshotForPane: (paneKey) => (row?.paneKey === paneKey ? [row] : []),
    subscribeStatusRowMutations: (listener) => {
      listeners.push(listener)
      return () => {}
    },
    subscribeStatusFreshness: () => () => {}
  }
  const foreground = { name: 'kimi' }
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'kimi',
    foregroundProcess: async () => foreground.name,
    confirmForegroundProcess: async () => foreground.name,
    getAgentStatusSnapshot: store.getStatusSnapshot,
    getAgentStatusSnapshotForPane: store.getStatusSnapshotForPane,
    getPublicAgentStatusSnapshotForPane: store.getStatusSnapshotForPane,
    size: { cols: 80, rows: 24 }
  })
  releases.push(runtime.attachAgentStatusStore(store), () => db.close())
  const print = async (data: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, data, Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  const hook = (eventName: string): void => {
    const before = row
    row = kimiHookRow(eventName)
    listeners.forEach((listener) => listener({ before, after: row }))
  }
  await runtime.listTerminals()
  await print(statusReport)
  hook('UserPromptSubmit')
  await print(`\x1b]133;A\x07Asked the coordinator.\r\n\x1b]133;B\x07${composer()}`)
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Kimi worker')
  return {
    write,
    print,
    hook,
    foreground,
    send: () => {
      const { id } = insertDirectRunMessage(db, run.id, 'Reply to your ask')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return id
    },
    type: () =>
      runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'x', Date.now()),
    deliveredAt: (id: string) => db.inbox.getMessageById(id)?.delivered_at,
    enters: () => write.mock.calls.filter(([, payload]) => payload === '\r').length
  }
}

it.each([
  ['cleared', undefined],
  ['never sent', '']
])('delivers one notice at the turn-end hook when the status report was %s', async (_, report) => {
  const worker = await kimiWorker(report)
  const message = worker.send()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(worker.write).not.toHaveBeenCalled()

  worker.hook('Stop')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(1)
})

it('types nothing into the shell Kimi exited to', async () => {
  const worker = await kimiWorker()
  worker.hook('Stop')
  worker.foreground.name = 'zsh'
  const message = worker.send()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.deliveredAt(message)).toBeNull()
})

it('presses no Enter when Kimi exits after its notice is typed', async () => {
  const worker = await kimiWorker()
  worker.hook('Stop')
  worker.write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      worker.foreground.name = 'zsh'
    }
    return true
  })
  worker.send()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(0)
})

it('presses no deferred Enter while a dialog covers its notice', async () => {
  const worker = await kimiWorker()
  worker.hook('Stop')
  worker.write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      worker.type()
      void worker.print('\x1b[2J\x1b[HAllow this command?')
    }
    return true
  })
  worker.send()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(0)
})

it('does not take a turn end from before the latest input', async () => {
  const worker = await kimiWorker()
  worker.hook('Stop')
  await vi.advanceTimersByTimeAsync(1_000)
  worker.type()
  worker.send()
  await vi.advanceTimersByTimeAsync(60_000)

  expect(worker.write).not.toHaveBeenCalled()
})

it("holds mail while Kimi's composer shows a draft or is covered, then delivers one notice", async () => {
  const worker = await kimiWorker()
  await worker.print(composer('please do not del'))
  worker.type()
  await vi.advanceTimersByTimeAsync(5_000)
  const message = worker.send()
  worker.hook('Stop')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(worker.write).not.toHaveBeenCalled()

  await worker.print('\x1b[2J\x1b[HAllow this command?')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(worker.write).not.toHaveBeenCalled()

  await worker.print(composer())
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.deliveredAt(message)).toEqual(expect.any(String))
  expect(pointerCount(worker.write)).toBe(1)
  expect(worker.enters()).toBe(1)
})
