// The atom surface log's cross-fence corrections, away from the processor registry's own feed: a
// delivered delete ends a generation and the ended write leaves live delivery, and pruning a path
// discovered after the save copies an array branch as an array.
import { describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '#shared/native-chat/a2ui/native-chat-a2ui-schemas'
import type { A2uiTranscriptRank } from '#shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  a2uiSessionGeneration,
  recordA2uiAtomFence,
  registerA2uiAtomFrame,
  saveA2uiClientModel
} from './native-chat-a2ui-atom-surfaces'

const rank = (sequence: number): A2uiTranscriptRank => ({ space: 0, sequence, index: 0 })
const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

const CREATE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [{ id: 'root', component: 'Text', text: 'x' }],
    dataModel: { x: 'original' }
  }
}

const DELETE_SURFACE: A2uiWireMessage = {
  version: '1.0',
  deleteSurface: { surfaceId: 'order_summary' }
}

describe('a2ui client model splice', () => {
  it('splices the saved model at its rank and drops a retired generation', () => {
    const draftUpdate: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'edit' }
    }
    const xUpdate: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/x', value: '1' }
    }
    recordA2uiAtomFence('splice-session', [CREATE], rank(0))
    recordA2uiAtomFence('splice-session', [draftUpdate], rank(1))
    saveA2uiClientModel(
      'splice-session',
      'order_summary',
      { draft: 'edit' },
      rank(1),
      a2uiSessionGeneration('splice-session')
    )
    recordA2uiAtomFence('splice-session', [xUpdate], rank(2))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('splice-session', 'order_summary', handle)
    const restore: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/', value: { draft: 'edit' } }
    }
    // The agent write recorded after the save replays over the restore, not under it.
    expect(handle.feed.mock.calls[0]![0]).toEqual([CREATE, draftUpdate, restore, xUpdate])

    // A retired session's delayed snapshot: the save carries a generation nobody holds.
    saveA2uiClientModel('splice-session', 'order_summary', { draft: 'stale' }, rank(2), 99)
    const second = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('splice-session', 'order_summary', second)
    expect(second.feed.mock.calls[0]![0]).toEqual([CREATE, draftUpdate, restore, xUpdate])
  })

  it('prunes the paths entries discovered after the save write', () => {
    // Out-of-order mounting: the snapshot at rank 2 never saw the rank-1 write that mounts
    // later, so the restore yields /x and the discovered write keeps its value.
    const lateX: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/x', value: 'late' }
    }
    const components: A2uiWireMessage = {
      version: '1.0',
      updateComponents: { surfaceId: 'order_summary', components: [] }
    }
    recordA2uiAtomFence('prune-session', [CREATE], rank(0))
    recordA2uiAtomFence('prune-session', [components], rank(2))
    saveA2uiClientModel(
      'prune-session',
      'order_summary',
      { x: 'original', draft: 'edited' },
      rank(2),
      a2uiSessionGeneration('prune-session')
    )
    recordA2uiAtomFence('prune-session', [lateX], rank(1))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('prune-session', 'order_summary', handle)
    const restore: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/', value: { draft: 'edited' } }
    }
    expect(handle.feed.mock.calls[0]![0]).toEqual([CREATE, lateX, components, restore])
  })
})

describe('a2ui atom surface delivery', () => {
  it('keeps an ended-generation write out of the live delivery', () => {
    // create(0), delete(2), then a replacement create(3) all deliver. An unseen write at rank 1
    // mounts against the live frame: a delivered delete ended its generation, so it leaves the
    // delivery batch and the frame keeps the replacement's value, while the ordered history keeps
    // it for a remount replay.
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [{ id: 'root', component: 'Text', text: { '@path': '/x' } }],
        dataModel: { x: 'replacement' }
      }
    }
    const oldGeneration: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/x', value: 'old-generation' }
    }
    recordA2uiAtomFence('ended-delivery-session', [CREATE], rank(0))
    recordA2uiAtomFence('ended-delivery-session', [DELETE_SURFACE], rank(2))
    recordA2uiAtomFence('ended-delivery-session', [replacement], rank(3))
    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('ended-delivery-session', 'order_summary', handle)
    recordA2uiAtomFence('ended-delivery-session', [oldGeneration], rank(1))
    // The registration feed carries the delivered history; the ended write never reaches the frame.
    expect(handle.post).not.toHaveBeenCalled()
    expect(handle.feed.mock.calls[0]![0]).toEqual([CREATE, DELETE_SURFACE, replacement])
  })

  it('copies array branches as arrays when pruning discovered paths', () => {
    // The rank-2 snapshot carries an items array; a rank-1 write discovered after the save targets
    // a path inside it. Pruning copies the branch levels, and an object spread would turn the items
    // array into a numeric-keyed object the root restore writes back into the surface.
    const discovered: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/items/0/missing', value: 'gone' }
    }
    recordA2uiAtomFence('array-prune-session', [CREATE], rank(0))
    saveA2uiClientModel(
      'array-prune-session',
      'order_summary',
      { items: [{ draft: 'edited' }], metadata: {} },
      rank(2),
      a2uiSessionGeneration('array-prune-session')
    )
    recordA2uiAtomFence('array-prune-session', [discovered], rank(1))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('array-prune-session', 'order_summary', handle)
    const feed: A2uiWireMessage[] = handle.feed.mock.calls[0]![0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed's last entry is the root restore the prune path wrote.
    const restore = feed.at(-1) as A2uiWireMessage & { updateDataModel?: { value?: unknown } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prune path restores the { items, metadata } root model; the next line asserts that shape.
    const value = restore.updateDataModel?.value as { items: unknown }
    expect(Array.isArray(value.items)).toBe(true)
    expect(value).toEqual({ items: [{ draft: 'edited' }], metadata: {} })
  })
})
