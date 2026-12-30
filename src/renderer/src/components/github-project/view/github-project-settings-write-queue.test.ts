import { describe, expect, it } from 'vitest'
import type { GitHubProjectSettings } from '#shared/github/projects/project-types'
import {
  createSerializedGitHubProjectSettingsWriter,
  omitViewOrderFromGitHubProjectSettings
} from './github-project-settings-write-queue'

function createDeferred(): {
  promise: Promise<void>
  resolve: () => void
  reject: (error: Error) => void
} {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type RecordedWrite = {
  payload: GitHubProjectSettings
  deferred: ReturnType<typeof createDeferred>
}

function createHarness(initial: GitHubProjectSettings) {
  let stored: GitHubProjectSettings = initial
  const pendingWrites: RecordedWrite[] = []
  const waiters = new Map<number, (write: RecordedWrite) => void>()

  const writer = createSerializedGitHubProjectSettingsWriter({
    readCurrent: () => stored,
    writeSettings: (next) => {
      const deferred = createDeferred()
      const record: RecordedWrite = { payload: next, deferred }
      const index = pendingWrites.push(record) - 1
      const waiter = waiters.get(index)
      if (waiter) {
        waiters.delete(index)
        waiter(record)
      }
      return deferred.promise.then(() => {
        // Mirror main-process fallback: omitting viewOrderByProject preserves stored tab order.
        stored = {
          ...next,
          viewOrderByProject:
            next.viewOrderByProject !== undefined
              ? next.viewOrderByProject
              : stored.viewOrderByProject
        }
      })
    }
  })

  function waitForWrite(index: number): Promise<RecordedWrite> {
    const existing = pendingWrites[index]
    if (existing) {
      return Promise.resolve(existing)
    }
    return new Promise((resolve) => {
      waiters.set(index, resolve)
    })
  }

  return {
    writer,
    getStored: () => stored,
    pendingWrites,
    waitForWrite
  }
}

describe('createSerializedGitHubProjectSettingsWriter', () => {
  const projectKey = 'organization:github:4247'
  const baseSettings: GitHubProjectSettings = {
    pinned: [],
    recent: [],
    lastViewByProject: { [projectKey]: { viewId: 'PVTV_1' } },
    viewOrderByProject: {},
    activeProject: { owner: 'github', ownerType: 'organization', number: 4247 }
  }

  it('preserves both viewOrderByProject and lastViewByProject when switchView overlaps updateViewOrder', async () => {
    const harness = createHarness(baseSettings)

    const reorderPromise = harness.writer.enqueue((previous) => ({
      ...previous,
      viewOrderByProject: { [projectKey]: ['PVTV_3', 'PVTV_1'] }
    }))
    const switchPromise = harness.writer.enqueue((previous) => ({
      ...omitViewOrderFromGitHubProjectSettings(previous),
      lastViewByProject: { ...previous.lastViewByProject, [projectKey]: { viewId: 'PVTV_3' } }
    }))

    // Only the reorder write starts first while switchView waits in the queue.
    const firstWrite = await harness.waitForWrite(0)
    expect(harness.pendingWrites).toHaveLength(1)
    expect(firstWrite.payload.viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_3', 'PVTV_1']
    })

    firstWrite.deferred.resolve()
    await reorderPromise

    const secondWrite = await harness.waitForWrite(1)
    expect(harness.pendingWrites).toHaveLength(2)
    expect('viewOrderByProject' in secondWrite.payload).toBe(false)
    expect(secondWrite.payload.lastViewByProject).toEqual({
      [projectKey]: { viewId: 'PVTV_3' }
    })

    secondWrite.deferred.resolve()
    await switchPromise

    expect(harness.getStored().viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_3', 'PVTV_1']
    })
    expect(harness.getStored().lastViewByProject).toEqual({
      [projectKey]: { viewId: 'PVTV_3' }
    })
  })

  it('preserves both lastViewByProject and viewOrderByProject when updateViewOrder overlaps switchView', async () => {
    const harness = createHarness(baseSettings)

    const switchPromise = harness.writer.enqueue((previous) => ({
      ...omitViewOrderFromGitHubProjectSettings(previous),
      lastViewByProject: { ...previous.lastViewByProject, [projectKey]: { viewId: 'PVTV_5' } }
    }))
    const reorderPromise = harness.writer.enqueue((previous) => ({
      ...previous,
      viewOrderByProject: { [projectKey]: ['PVTV_5', 'PVTV_1'] }
    }))

    const firstWrite = await harness.waitForWrite(0)
    expect(harness.pendingWrites).toHaveLength(1)
    firstWrite.deferred.resolve()
    await switchPromise

    const secondWrite = await harness.waitForWrite(1)
    expect(harness.pendingWrites).toHaveLength(2)
    // Reorder reads fresh state containing PVTV_5 after switchView settled.
    expect(secondWrite.payload.lastViewByProject).toEqual({
      [projectKey]: { viewId: 'PVTV_5' }
    })
    expect(secondWrite.payload.viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_5', 'PVTV_1']
    })

    secondWrite.deferred.resolve()
    await reorderPromise

    expect(harness.getStored().lastViewByProject).toEqual({
      [projectKey]: { viewId: 'PVTV_5' }
    })
    expect(harness.getStored().viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_5', 'PVTV_1']
    })
  })

  it('executes rapid back-to-back reorders in FIFO order and recovers after a rejected write', async () => {
    const harness = createHarness(baseSettings)

    const failing = harness.writer.enqueue((previous) => ({
      ...previous,
      viewOrderByProject: { [projectKey]: ['PVTV_bad'] }
    }))
    const first = harness.writer.enqueue((previous) => ({
      ...previous,
      viewOrderByProject: { [projectKey]: ['PVTV_3', 'PVTV_1', 'PVTV_5'] }
    }))
    const second = harness.writer.enqueue((previous) => ({
      ...previous,
      viewOrderByProject: { [projectKey]: ['PVTV_3', 'PVTV_5', 'PVTV_1'] }
    }))

    const failedWrite = await harness.waitForWrite(0)
    failedWrite.deferred.reject(new Error('transient ipc failure'))
    await expect(failing).rejects.toThrow('transient ipc failure')

    const secondWrite = await harness.waitForWrite(1)
    expect(harness.pendingWrites).toHaveLength(2)
    expect(secondWrite.payload.viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_3', 'PVTV_1', 'PVTV_5']
    })
    secondWrite.deferred.resolve()
    await first

    const thirdWrite = await harness.waitForWrite(2)
    expect(harness.pendingWrites).toHaveLength(3)
    expect(thirdWrite.payload.viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_3', 'PVTV_5', 'PVTV_1']
    })
    thirdWrite.deferred.resolve()
    await second

    expect(harness.getStored().viewOrderByProject).toEqual({
      [projectKey]: ['PVTV_3', 'PVTV_5', 'PVTV_1']
    })
  })
})
