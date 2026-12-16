import { describe, expect, it } from 'vitest'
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
})
