import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  pointerCount,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** An idle terminal whose `check --wait` loop has just seen a wait end. */
async function idleTerminal() {
  vi.useFakeTimers()
  const db = createDatabase('orca-pointer-waiter-grace-')
  const harness = await createRuntime(db)
  await driveToLiveIdle(harness.runtime)
  const send = async () => {
    db.insertMessage({ from: 'term_worker', to: TERMINAL_HANDLE, subject: 'Reply', type: 'status' })
    harness.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(0)
  }
  const endWait = async () => {
    const wait = harness.runtime.waitForMessage(TERMINAL_HANDLE, { timeoutMs: 1_000 })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(wait).resolves.toBe('timed_out')
  }
  return { ...harness, send, endWait }
}

// A `check --wait` loop has no waiter for the instant between one wait ending and the next starting.
describe('mail landing while a check loop re-arms its wait', () => {
  it('waits for the re-armed wait instead of typing a pointer', async () => {
    const { runtime, write, send, endWait } = await idleTerminal()
    await endWait()
    await send()
    expect(pointerCount(write)).toBe(0)

    const rearmed = runtime.waitForMessage(TERMINAL_HANDLE, { timeoutMs: 60_000 })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    runtime.cancelMessageWaiters(TERMINAL_HANDLE)
    await expect(rearmed).resolves.toBe('cancelled')
  })

  it('types the pointer once the grace passes with no wait back', async () => {
    const { write, send, endWait } = await idleTerminal()
    await endWait()
    await send()
    expect(pointerCount(write)).toBe(0)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(pointerCount(write)).toBe(1)
  })
})
