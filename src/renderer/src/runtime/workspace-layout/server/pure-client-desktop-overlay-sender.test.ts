import { describe, expect, it, vi } from 'vitest'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { createOverlayPatchSender, mergeOverlayPatches } from './pure-client-desktop-overlay-sender'

describe('mergeOverlayPatches', () => {
  it('applies the newer patch over the older one, key by key', () => {
    const merged = mergeOverlayPatches(
      {
        browserPagesRemove: ['gone'],
        browserTabMetaSet: { a: { sessionProfileId: 'old' }, b: { sessionProfileId: 'b' } },
        draftsSet: { d: { filePath: '/d', relativePath: 'd', worktreeId: 'w', language: 'x' } }
      },
      {
        browserPagesSet: { gone: [] },
        browserTabMetaSet: { a: { sessionProfileId: 'new' } },
        browserTabMetaRemove: ['b'],
        draftsRemove: ['d']
      }
    )
    expect(merged).toEqual({
      browserPagesSet: { gone: [] },
      browserTabMetaSet: { a: { sessionProfileId: 'new' } },
      browserTabMetaRemove: ['b'],
      draftsRemove: ['d']
    })
  })

  it('keeps the stand-in ids of whichever patch set the tab’s pages', () => {
    const merged = mergeOverlayPatches(
      { browserPagesSet: { t: [] }, browserPagesKeepSaved: { t: ['s'] } },
      { browserTabMetaSet: { t: { sessionProfileId: 'p' } } }
    )
    expect(merged?.browserPagesKeepSaved).toEqual({ t: ['s'] })
    const replaced = mergeOverlayPatches(merged, { browserPagesSet: { t: [] } })
    expect(replaced).not.toHaveProperty('browserPagesKeepSaved')
  })
})

describe('createOverlayPatchSender', () => {
  it('keeps a patch main did not take and sends it again with what came after', async () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    let take = false
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return Promise.resolve(take)
    })
    sender.send({ browserTabMetaSet: { a: { sessionProfileId: 'first' } } })
    expect(await sender.settled()).toBe(false)

    take = true
    sender.send({ browserTabMetaSet: { b: { sessionProfileId: 'second' } } })
    expect(await sender.settled()).toBe(true)
    expect(sent.at(-1)).toEqual({
      browserTabMetaSet: { a: { sessionProfileId: 'first' }, b: { sessionProfileId: 'second' } }
    })
    sender.stopRetrying()
  })

  it('sends one patch at a time, in order', async () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return Promise.resolve(true)
    })
    sender.send({ browserPagesRemove: ['x'] })
    sender.send({ browserPagesRemove: ['y'] })
    expect(sent).toEqual([{ browserPagesRemove: ['x'] }])
    expect(await sender.settled()).toBe(true)
    expect(sent).toEqual([{ browserPagesRemove: ['x'] }, { browserPagesRemove: ['y'] }])
  })

  it('does not retry after it was told to stop, even for a save still out', async () => {
    vi.useFakeTimers()
    try {
      const sent: PureClientDesktopOverlayPatch[] = []
      let refuse!: () => void
      const sender = createOverlayPatchSender('env', (_env, patch) => {
        sent.push(patch)
        return sent.length === 1
          ? new Promise<boolean>((resolve) => (refuse = () => resolve(false)))
          : Promise.resolve(true)
      })
      sender.send({ browserPagesRemove: ['x'] })
      sender.stopRetrying()
      refuse()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sent).toHaveLength(1)
      // The refused patch is kept for the next explicit send.
      sender.send({ browserPagesRemove: ['y'] })
      await vi.advanceTimersByTimeAsync(0)
      expect(sent.at(-1)).toEqual({ browserPagesRemove: ['x', 'y'] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends what waits at once when the window closes, without waiting for an earlier save', () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return new Promise<boolean>(() => {})
    })
    sender.send({ browserPagesRemove: ['x'] })
    sender.send({ browserPagesRemove: ['y'] })
    expect(sent).toHaveLength(1)
    sender.sendWaitingNow()
    expect(sent).toEqual([{ browserPagesRemove: ['x'] }, { browserPagesRemove: ['y'] }])
  })

  it('keeps a close-time save main refused, for when the window stays open', async () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    let take = false
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return Promise.resolve(take)
    })
    sender.send({ browserPagesRemove: ['x'] })
    sender.send({ browserPagesRemove: ['y'] })
    sender.stopRetrying()
    sender.sendWaitingNow()
    expect(sent).toHaveLength(2)
    // Close was canceled: the window stays, and the next settle sends what main refused.
    take = true
    expect(await sender.settled()).toBe(true)
    expect(sent).toHaveLength(3)
    expect(sent[2]?.browserPagesRemove).toEqual(expect.arrayContaining(['x', 'y']))
    sender.stopRetrying()
  })

  it('retries an earlier save that failed late with the later values on top', async () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    let refuseFirst!: () => void
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return sent.length === 1
        ? new Promise<boolean>((resolve) => (refuseFirst = () => resolve(false)))
        : Promise.resolve(true)
    })
    sender.send({ browserTabMetaSet: { a: { sessionProfileId: 'old' } } })
    sender.send({ browserTabMetaSet: { a: { sessionProfileId: 'new' } } })
    sender.sendWaitingNow()
    refuseFirst()
    expect(await sender.settled()).toBe(false)
    expect(await sender.settled()).toBe(true)
    expect(sent).toHaveLength(3)
    expect(sent.at(-1)).toEqual({ browserTabMetaSet: { a: { sessionProfileId: 'new' } } })
    sender.stopRetrying()
  })

  it('does not let a refused close-time save undo a newer save sent after it', async () => {
    const sent: PureClientDesktopOverlayPatch[] = []
    let takeFirst!: () => void
    let refuseClose!: () => void
    let takeC!: () => void
    const replies = [
      new Promise<boolean>((resolve) => (takeFirst = () => resolve(true))),
      new Promise<boolean>((resolve) => (refuseClose = () => resolve(false))),
      new Promise<boolean>((resolve) => (takeC = () => resolve(true)))
    ]
    const sender = createOverlayPatchSender('env', (_env, patch) => {
      sent.push(patch)
      return replies[sent.length - 1] ?? Promise.resolve(true)
    })
    const url = (pageUrl: string): PureClientDesktopOverlayPatch => ({
      browserTabMetaSet: { a: { sessionProfileId: pageUrl } }
    })
    sender.send(url('A'))
    sender.send(url('B'))
    sender.sendWaitingNow()
    // Close was canceled; the user moves on to C, which goes out once the first save is taken.
    sender.send(url('C'))
    takeFirst()
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toEqual(url('C'))
    refuseClose()
    await vi.waitFor(() => expect(replies[1]).resolves.toBe(false))
    takeC()
    expect(await sender.settled()).toBe(true)
    expect(sent.at(-1)).toEqual(url('C'))
    sender.stopRetrying()
  })
})
