import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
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
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('uses a configured Run policy at the actual PTY pointer boundary', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-wake-run-')
  try {
    const { runtime, write } = await createRuntime(db)
    await driveToLiveIdle(runtime)
    await vi.advanceTimersByTimeAsync(4000)
    const run = db.createRun({
      objective: 'coordinate',
      coordinatorHandle: TERMINAL_HANDLE,
      coordinatorPaneKey: PANE_KEY,
      wakePolicy: { wakeEvery: 2, wakeDeadlineMs: 60_000 }
    })
    const mailbox = `run:${run.id}`
    const post = (from: string) => {
      const message = db.insertMessage({
        runId: run.id,
        from,
        to: mailbox,
        subject: 'routine',
        type: 'status',
        deliveryContract: 'current_delivery'
      })
      db.db
        .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
        .run(new Date().toISOString(), message.id)
      runtime.deliverPendingMessagesForHandle(mailbox)
      return message.id
    }
    const first = post('term_a')
    await vi.advanceTimersByTimeAsync(5000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(first)?.delivered_at).toBeNull()
    post('term_b')
    await vi.advanceTimersByTimeAsync(1000)
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.find(([, payload]) => isMailboxPointer(payload))?.[1]).toContain(
      '2 orchestration messages'
    )
  } finally {
    db.close()
    vi.clearAllTimers()
  }
})
