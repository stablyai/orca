import { describe, expect, it, vi } from 'vitest'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import {
  beginRemotePathMappingDraftSave,
  completeRemotePathMappingDraftSave,
  createRemotePathMappingWriteQueue,
  openRemotePathMappingDraftSession
} from './remote-path-mapping-writes'

const mappingA: RemotePathMapping = {
  id: 'a',
  hostId: 'runtime:win-box',
  hostPrefix: 'G:\\DriveA',
  localPrefix: '/Users/me/DriveA'
}

const mappingB: RemotePathMapping = {
  id: 'b',
  hostId: 'runtime:win-box',
  hostPrefix: 'G:\\DriveB',
  localPrefix: '/Users/me/DriveB'
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createRemotePathMappingWriteQueue', () => {
  it('serializes overlapping toggle and remove writes so earlier mutations are never lost', async () => {
    const firstWrite = deferred<void>()
    const secondWrite = deferred<void>()
    const thirdWrite = deferred<void>()
    const persisted: RemotePathMapping[][] = []
    let callIndex = 0
    const persist = vi.fn(async (next: RemotePathMapping[]) => {
      persisted.push(next)
      callIndex += 1
      if (callIndex === 1) {
        await firstWrite.promise
      } else if (callIndex === 2) {
        await secondWrite.promise
      } else {
        await thirdWrite.promise
      }
    })

    const queue = createRemotePathMappingWriteQueue([mappingA, mappingB], persist)

    // Trigger toggle A, then toggle B before write 1 finishes, then remove A before write 2 finishes.
    const p1 = queue.enqueue((current) =>
      current.map((entry) => (entry.id === 'a' ? { ...entry, openLocallyByDefault: true } : entry))
    )
    const p2 = queue.enqueue((current) =>
      current.map((entry) => (entry.id === 'b' ? { ...entry, openLocallyByDefault: true } : entry))
    )
    const p3 = queue.enqueue((current) => current.filter((entry) => entry.id !== 'a'))

    // Stale external prop sync while writes are in flight must not clobber the authoritative queue state.
    queue.syncExternal([mappingA, mappingB])

    expect(persist).toHaveBeenCalledTimes(1)
    expect(persisted[0]).toEqual([{ ...mappingA, openLocallyByDefault: true }, mappingB])

    firstWrite.resolve()
    await p1
    await Promise.resolve()
    expect(persist).toHaveBeenCalledTimes(2)
    expect(persisted[1]).toEqual([
      { ...mappingA, openLocallyByDefault: true },
      { ...mappingB, openLocallyByDefault: true }
    ])

    secondWrite.resolve()
    await p2
    await Promise.resolve()
    expect(persist).toHaveBeenCalledTimes(3)
    expect(persisted[2]).toEqual([{ ...mappingB, openLocallyByDefault: true }])

    thirdWrite.resolve()
    await expect(p3).resolves.toEqual([{ ...mappingB, openLocallyByDefault: true }])
  })

  it('keeps draft state and surfaces an error on save failure, clearing only after a successful save', async () => {
    const persist = vi
      .fn<(next: RemotePathMapping[]) => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce(undefined)

    const queue = createRemotePathMappingWriteQueue([mappingA], persist)
    let draft: RemotePathMapping | null = mappingB
    let saveError: string | null = null

    const saveDraft = async (candidate: RemotePathMapping): Promise<void> => {
      saveError = null
      try {
        await queue.enqueue((current) => [...current, candidate])
        draft = null
      } catch (error) {
        saveError = error instanceof Error ? error.message : 'failed'
      }
    }

    await saveDraft(mappingB)
    expect(draft).toEqual(mappingB)
    expect(saveError).toBe('disk full')

    await saveDraft(mappingB)
    expect(draft).toBeNull()
    expect(saveError).toBeNull()
    expect(persist).toHaveBeenNthCalledWith(2, [mappingA, mappingB])
  })

  it('preserves a newer draft when an earlier in-flight save succeeds or fails', () => {
    const sessionA = openRemotePathMappingDraftSession(1, mappingA)
    const savingA = beginRemotePathMappingDraftSave(sessionA, sessionA.token)
    expect(savingA?.saving).toBe(true)

    // User switches to editing mapping B before A finishes persisting.
    const sessionB = openRemotePathMappingDraftSession(2, mappingB)

    // Late completion (success) of A must not clear draft B.
    const afterASuccess = completeRemotePathMappingDraftSave(
      sessionB,
      sessionA.token,
      true,
      'Failed to save'
    )
    expect(afterASuccess).toBe(sessionB)

    // Late failure of A must not overwrite draft B or inject A's error message.
    const afterAFailure = completeRemotePathMappingDraftSave(
      sessionB,
      sessionA.token,
      false,
      'Failed to save'
    )
    expect(afterAFailure).toBe(sessionB)
    expect(afterAFailure?.error).toBeNull()

    // Active draft B failure retains B with error; subsequent success clears B.
    const savingB = beginRemotePathMappingDraftSave(sessionB, sessionB.token)
    const failedB = completeRemotePathMappingDraftSave(
      savingB,
      sessionB.token,
      false,
      'Failed to save'
    )
    expect(failedB).toEqual({
      token: sessionB.token,
      draft: mappingB,
      saving: false,
      error: 'Failed to save'
    })
    const retryB = beginRemotePathMappingDraftSave(failedB, sessionB.token)
    expect(
      completeRemotePathMappingDraftSave(retryB, sessionB.token, true, 'Failed to save')
    ).toBeNull()
  })
})
