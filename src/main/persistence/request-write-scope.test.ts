// Invariant: a request's reply waits for the writes it queued, never for another request's.
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { afterRequestWrites, noteRequestWrite } from './request-write-scope'

vi.mock('../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => (release = resolve))
  return { promise, release }
}

/** Settled within a few turns of the event loop, without real time. */
async function settledSoon(promise: Promise<unknown>): Promise<boolean> {
  let settled = false
  void promise.then(() => (settled = true))
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  return settled
}

describe('request write scopes', () => {
  it('concurrent requests each wait only for their own writes', async () => {
    const slow = deferred()
    const first = afterRequestWrites(async () => {
      noteRequestWrite(slow.promise)
      return 'first'
    })
    const second = afterRequestWrites(async () => {
      noteRequestWrite(Promise.resolve())
      return 'second'
    })
    expect(await settledSoon(second)).toBe(true)
    expect(await settledSoon(first)).toBe(false)
    slow.release()
    await expect(first).resolves.toBe('first')
  })

  it('a queued lifecycle command runs in its own request, not the one draining the queue', async () => {
    const queue = new WorkspaceLifecycleQueue(async () => {})
    const firstRun = deferred()
    const secondWrite = deferred()
    const first = afterRequestWrites(() =>
      queue.submit('ws', { kind: 'close', run: () => firstRun.promise })
    )
    const second = afterRequestWrites(() =>
      queue.submit('ws', {
        kind: 'close',
        run: async () => {
          noteRequestWrite(secondWrite.promise)
        }
      })
    )
    firstRun.release()
    expect(await settledSoon(first)).toBe(true)
    expect(await settledSoon(second)).toBe(false)
    secondWrite.release()
    await second
  })
})
