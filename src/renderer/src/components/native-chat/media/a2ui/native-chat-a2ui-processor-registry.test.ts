// The registry owns every per-session a2ui state, so the release the session lifecycle calls
// takes all of it with it: the processor disposed (its surfaces torn down), the registry entry
// gone, and the sender the delegating action handler reads at action time dropped with them.
import { describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
  a2uiModelPaths,
  a2uiReplaySlice,
  narrowAncestorReplayWrites
} from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-ordered-log'
import {
  sortA2uiTranscriptOrder,
  type A2uiTranscriptRank
} from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-order'
import {
  feedA2uiMessages,
  getA2uiProcessor,
  releaseA2uiSession,
  setA2uiActionSender
} from './native-chat-a2ui-processor-registry'
import {
  a2uiClientModel,
  recordA2uiAtomFence,
  registerA2uiAtomFrame,
  saveA2uiClientModel,
  a2uiSessionGeneration
} from './native-chat-a2ui-atom-surfaces'

const rank = (sequence: number): A2uiTranscriptRank => ({ space: 0, sequence, index: 0 })

const BASIC_CATALOG = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

const CREATE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: BASIC_CATALOG,
    components: [
      { id: 'root', component: 'Card', child: 'col' },
      { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
      { id: 'headline', component: 'Text', text: { '@path': '/summaryText' } },
      {
        id: 'confirm_btn',
        component: 'Button',
        child: 'confirm_label',
        action: {
          event: { name: 'confirm_order', context: { orderId: { '@path': '/orderId' } } }
        }
      },
      { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
    ],
    dataModel: { orderId: 'ORD-4821', summaryText: '2 items ready' }
  }
}

const fire = (processor: ReturnType<typeof getA2uiProcessor>): Promise<void> =>
  processor
    .getSurfaces()
    .get('order_summary')!
    .dispatchAction({ name: 'confirm_order', context: { orderId: 'ORD-4821' } }, 'confirm_btn')

const UPDATE_DATA_MODEL: A2uiWireMessage = {
  version: '1.0',
  updateDataModel: { surfaceId: 'order_summary', path: '/', value: { orderId: 'ORD-9' } }
}

const updateDataModelWith = (orderId: string): A2uiWireMessage => ({
  version: '1.0',
  updateDataModel: { surfaceId: 'order_summary', path: '/', value: { orderId } }
})

const DELETE_SURFACE: A2uiWireMessage = {
  version: '1.0',
  deleteSurface: { surfaceId: 'order_summary' }
}

describe('a2ui processor registry release', () => {
  it('drops the processor, its surfaces and the session sender', async () => {
    const processor = getA2uiProcessor('release-session')
    processor.processMessagesWithErrors([CREATE])
    expect(processor.getSurfaces().has('order_summary')).toBe(true)

    const sender = vi.fn()
    setA2uiActionSender('release-session', sender)
    await fire(processor)
    expect(sender).toHaveBeenCalledTimes(1)

    releaseA2uiSession('release-session')

    expect(processor.getSurfaces().size).toBe(0)
    const fresh = getA2uiProcessor('release-session')
    expect(fresh).not.toBe(processor)
    fresh.processMessagesWithErrors([CREATE])
    await fire(fresh)
    expect(sender).toHaveBeenCalledTimes(1)
  })

  it('replays an update queued before its create fence lands', async () => {
    // A virtualized transcript mounts the update fence while the create stays out of view.
    const processor = getA2uiProcessor('pending-replay-session')
    feedA2uiMessages('pending-replay-session', [UPDATE_DATA_MODEL], undefined)
    expect(processor.getSurfaces().has('order_summary')).toBe(false)

    feedA2uiMessages('pending-replay-session', [CREATE], undefined)
    // The replay rides a microtask: the create op finishes its own payload first.
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-9'
    })
  })

  it('drops the queued update when a delete of the absent surface passes through', async () => {
    const processor = getA2uiProcessor('pending-delete-session')
    feedA2uiMessages('pending-delete-session', [UPDATE_DATA_MODEL, DELETE_SURFACE], undefined)
    expect(processor.getSurfaces().has('order_summary')).toBe(false)

    feedA2uiMessages('pending-delete-session', [CREATE], undefined)
    // The replay rides a microtask: without the delete-drop the stale update applies after it.
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-4821',
      summaryText: '2 items ready'
    })
  })

  it('replays updates in transcript order when the rows mount out of sequence', async () => {
    const processor = getA2uiProcessor('pending-order-session')
    // Row B mounts first; in the transcript A precedes B, so B is the update that must win.
    feedA2uiMessages('pending-order-session', [updateDataModelWith('ORD-B')], rank(2))
    feedA2uiMessages('pending-order-session', [updateDataModelWith('ORD-A')], rank(1))
    expect(processor.getSurfaces().has('order_summary')).toBe(false)

    feedA2uiMessages('pending-order-session', [CREATE], rank(0))
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-B'
    })
  })

  it('keeps a replacement create fed after an earlier logged delete', () => {
    // The batch's own delete lands first; the create behind it is the replacement generation,
    // not an older one — the suppression compares the logged delete's rank against the create's,
    // and an earlier delete's lower rank must not silence it.
    const processor = getA2uiProcessor('suppression-session')
    feedA2uiMessages('suppression-session', [CREATE], rank(0))
    feedA2uiMessages('suppression-session', [DELETE_SURFACE], rank(1))
    expect(processor.getSurfaces().has('order_summary')).toBe(false)
    feedA2uiMessages('suppression-session', [CREATE], rank(2))
    feedA2uiMessages('suppression-session', [DELETE_SURFACE, CREATE], rank(3))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-4821',
      summaryText: '2 items ready'
    })
  })

  it('keeps a user-edited path when an unrelated update replays late', async () => {
    const processor = getA2uiProcessor('draft-session')
    const updateWith = (path: string, value: unknown): A2uiWireMessage => ({
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path, value }
    })
    feedA2uiMessages('draft-session', [CREATE], rank(0))
    feedA2uiMessages('draft-session', [updateWith('/draft', 'seed')], rank(2))
    // The user's edit writes the same model path a binder writes; it is not a log entry.
    processor.processMessagesWithErrors([updateWith('/draft', 'edited')])
    feedA2uiMessages('draft-session', [updateWith('/unrelated', 'x')], rank(1))
    await Promise.resolve()
    const model = processor.getSurfaces().get('order_summary')?.dataModel
    expect(model?.get('/draft')).toBe('edited')
    expect(model?.get('/unrelated')).toBe('x')
  })

  it('rejects an obsolete create even when the surface is absent', () => {
    // The delete mounts before the create it ended: the surface is absent when the obsolete
    // create arrives, and liveness must not be a prerequisite for the generation check.
    const processor = getA2uiProcessor('absent-obsolete-session')
    feedA2uiMessages('absent-obsolete-session', [CREATE], rank(0))
    feedA2uiMessages('absent-obsolete-session', [DELETE_SURFACE], rank(1))
    expect(processor.getSurfaces().has('order_summary')).toBe(false)
    feedA2uiMessages('absent-obsolete-session', [CREATE], rank(0))
    expect(processor.getSurfaces().has('order_summary')).toBe(false)
  })

  it('rejects a queued update from a deleted generation', async () => {
    // The delete purges what was queued; the obsolete update arrives after the purge, and the
    // logged boundary rejects it before the enqueue instead of overwriting the replacement.
    const processor = getA2uiProcessor('queue-generation-session')
    feedA2uiMessages('queue-generation-session', [DELETE_SURFACE], rank(1))
    feedA2uiMessages('queue-generation-session', [UPDATE_DATA_MODEL], rank(0))
    feedA2uiMessages('queue-generation-session', [CREATE], rank(2))
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-4821',
      summaryText: '2 items ready'
    })
  })

  it('reconciles a queued update with the live update that beat its replay', async () => {
    // The create schedules the replay microtask; a live update lands before it runs. The replay
    // compares against the delivered history instead of applying the older queued write last.
    const processor = getA2uiProcessor('reconcile-session')
    feedA2uiMessages('reconcile-session', [UPDATE_DATA_MODEL], rank(1))
    feedA2uiMessages('reconcile-session', [CREATE], rank(0))
    feedA2uiMessages('reconcile-session', [updateDataModelWith('ORD-B')], rank(2))
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-B'
    })
  })
})

describe('a2ui atom surface log', () => {
  it('drops an absent-surface delete instead of buffering it for a later create', () => {
    // The update waits held; the delete of the absent surface kills it — the update's rank
    // precedes the boundary — and the delete rides the log: the ordered replay ends where the
    // transcript ended, not buffered behind the create it would wipe.
    recordA2uiAtomFence('absent-delete-session', [UPDATE_DATA_MODEL], rank(1))
    recordA2uiAtomFence('absent-delete-session', [DELETE_SURFACE], rank(2))
    recordA2uiAtomFence('absent-delete-session', [CREATE], rank(0))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('absent-delete-session', 'order_summary', handle)
    expect(handle.feed.mock.calls.map(([messages]) => messages)).toEqual([[CREATE, DELETE_SURFACE]])
    expect(handle.post).not.toHaveBeenCalled()
  })

  it('keeps the replacement generation across a delete that mounted after its update', () => {
    // Mount order update(3), delete(1), create(2): the purge keeps the rank-3 update — it
    // belongs to the replacement create — and the ordered stream ends with it applied.
    recordA2uiAtomFence('generation-session', [updateDataModelWith('ORD-LATE')], rank(3))
    recordA2uiAtomFence('generation-session', [DELETE_SURFACE], rank(1))
    recordA2uiAtomFence('generation-session', [CREATE], rank(2))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('generation-session', 'order_summary', handle)
    expect(handle.feed.mock.calls.map(([messages]) => messages)).toEqual([
      [DELETE_SURFACE, CREATE, updateDataModelWith('ORD-LATE')]
    ])
  })

  it('drops a same-row update before the delete that shares its rank', () => {
    // One fence carries update, delete and create at a single rank: the boundary falls back to
    // position within the row, so the update before the delete dies and the create after lives.
    recordA2uiAtomFence('same-rank-session', [UPDATE_DATA_MODEL, DELETE_SURFACE, CREATE], rank(4))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('same-rank-session', 'order_summary', handle)
    expect(handle.feed.mock.calls.map(([messages]) => messages)).toEqual([[DELETE_SURFACE, CREATE]])
  })

  it('replays the ordered log to a live frame when an earlier row appends late', () => {
    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('live-order-session', 'order_summary', handle)
    recordA2uiAtomFence('live-order-session', [CREATE], rank(0))
    // The frame posts the delta and, as the log's waiter, takes the full feed too.
    expect(handle.post).toHaveBeenCalledTimes(1)
    expect(handle.feed.mock.calls.map(([messages]) => messages)).toEqual([[CREATE]])

    // B appends live (the frame posts the delta); A's row mounts later at an earlier order.
    recordA2uiAtomFence('live-order-session', [updateDataModelWith('ORD-B')], rank(2))
    expect(handle.post).toHaveBeenCalledTimes(2)
    recordA2uiAtomFence('live-order-session', [updateDataModelWith('ORD-A')], rank(1))

    // The append precedes what the frame applied: the slice from its rank up replays, B last —
    // the leading create stays out, or the replay would replace the live model.
    expect(handle.post).toHaveBeenCalledTimes(2)
    expect(handle.feed).toHaveBeenCalledTimes(2)
    expect(handle.feed.mock.calls[1]![0]).toEqual([
      updateDataModelWith('ORD-A'),
      updateDataModelWith('ORD-B')
    ])
  })
})

describe('a2ui transcript order', () => {
  it('sorts ranked entries into the slots the unranked ones hold', () => {
    // A pairwise tie on undefined would reverse the ranked entries around the hole.
    const entries = [
      { at: 'b', order: rank(2) },
      { at: 'hole', order: undefined },
      { at: 'a', order: rank(1) }
    ]
    expect(
      sortA2uiTranscriptOrder(entries, (entry) => entry.order).map((entry) => entry.at)
    ).toEqual(['a', 'hole', 'b'])
  })

  it('ties equal ranks into arrival order', () => {
    const entries = [
      { at: 'first', order: rank(1) },
      { at: 'second', order: rank(1) }
    ]
    expect(
      sortA2uiTranscriptOrder(entries, (entry) => entry.order).map((entry) => entry.at)
    ).toEqual(['first', 'second'])
  })
})

// The slice helpers, shared by the slice and narrowing describes below.
const entry = (value: unknown, sequence: number, seq: number) => ({
  value,
  order: rank(sequence),
  seq
})
const accessors = {
  modelPaths: (held: { value: unknown }) => a2uiModelPaths(held.value),
  isBoundary: (held: { value: unknown }) =>
    'createSurface' in (held.value as object) || 'deleteSurface' in (held.value as object),
  isCreate: (held: { value: unknown }) => 'createSurface' in (held.value as object),
  valueOf: (held: { value: unknown }) => held.value
}
const create = { createSurface: { surfaceId: 's' } }
const seed = { updateDataModel: { surfaceId: 's', path: '/draft', value: 'seed' } }
const late = { updateDataModel: { surfaceId: 's', path: '/unrelated', value: 'x' } }
const components = { updateComponents: { surfaceId: 's', components: [] } }

describe('a2ui replay slice', () => {
  it('keeps a batch entry that writes no model path', () => {
    const batch = [entry(components, 1, 2), entry(late, 1, 3)]
    const entries = [entry(create, 0, 0), entry(seed, 2, 1), ...batch]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors).map((held) => held.value)
    ).toEqual([components, late])
  })

  it('keeps a delivered update an ancestor path overlaps', () => {
    const deep = { updateDataModel: { surfaceId: 's', path: '/draft/x', value: 'deep' } }
    const batch = [entry(deep, 1, 2)]
    const entries = [entry(create, 0, 0), entry(seed, 2, 1), ...batch]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors).map((held) => held.value)
    ).toEqual([deep, seed])
  })

  it('keeps a delivered component update a model-writing batch cannot order', () => {
    const oldText = { updateComponents: { surfaceId: 's', components: [{ text: 'old' }] } }
    const newText = { updateComponents: { surfaceId: 's', components: [{ text: 'new' }] } }
    const batch = [entry(oldText, 1, 2), entry(late, 1, 3)]
    const entries = [entry(create, 0, 0), entry(newText, 2, 1), ...batch]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors).map((held) => held.value)
    ).toEqual([oldText, late, newText])
  })

  it('drops a delivered model write a component-only batch cannot order', () => {
    const batch = [entry(components, 1, 2)]
    const entries = [entry(create, 0, 0), entry(seed, 2, 1), ...batch]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors).map((held) => held.value)
    ).toEqual([components])
  })

  it('keeps newer writes a retained replacement touches', () => {
    // The retained root write replays narrowed to the batch's /a, so the coverage it extends
    // is /a: a write under /a survives, the disjoint /b does not.
    const rootWrite = { updateDataModel: { surfaceId: 's', path: '/', value: { a: 'rootA' } } }
    const newB = { updateDataModel: { surfaceId: 's', path: '/b', value: 'newB' } }
    const underA = { updateDataModel: { surfaceId: 's', path: '/a/child', value: 'underA' } }
    const lateA = { updateDataModel: { surfaceId: 's', path: '/a', value: 'late' } }
    const batch = [entry(lateA, 1, 3)]
    const entries = [
      entry(create, 0, 0),
      entry(rootWrite, 2, 1),
      entry(newB, 3, 2),
      entry(underA, 3, 4),
      ...batch
    ]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(3), batch, accessors).map((held) => held.value)
    ).toEqual([lateA, rootWrite, underA])
  })

  it('treats the empty model path as the root', () => {
    const emptyWrite = { updateDataModel: { surfaceId: 's', path: '', value: { name: 'late' } } }
    const nameWrite = { updateDataModel: { surfaceId: 's', path: '/name', value: 'newName' } }
    const batch = [entry(emptyWrite, 1, 2)]
    const entries = [entry(create, 0, 0), entry(nameWrite, 2, 1), ...batch]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors).map((held) => held.value)
    ).toEqual([emptyWrite, nameWrite])
  })

  it('keeps the replacement generation initialization behind a late update', () => {
    const del = { deleteSurface: { surfaceId: 's' } }
    const replacement = { createSurface: { surfaceId: 's', dataModel: {} } }
    const init = { updateDataModel: { surfaceId: 's', path: '/draft', value: 'new' } }
    const batch = [entry({ updateComponents: { surfaceId: 's', components: [] } }, 1, 2)]
    const entries = [
      entry(create, 0, 0),
      entry(del, 2, 1),
      entry(replacement, 3, 2),
      entry(init, 4, 3),
      ...batch
    ]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(4), batch, accessors).map((held) => held.value)
    ).toEqual([batch[0]!.value, del, replacement, init])
  })
})

const narrowAccessors = {
  valueOf: (held: { value: unknown; order: A2uiTranscriptRank; seq: number }): unknown =>
    held.value,
  rewrite: (
    held: { value: unknown; order: A2uiTranscriptRank; seq: number },
    path: string,
    subtree: unknown
  ) => ({
    ...held,
    value: {
      ...(held.value as Record<string, unknown>),
      updateDataModel: {
        ...((held.value as Record<string, unknown>).updateDataModel as Record<string, unknown>),
        path,
        value: subtree
      }
    }
  })
}

describe('a2ui replay narrowing', () => {
  it('narrows a retained root write to the batch subtree', () => {
    // The retained root write carries /draft the late batch never touches: narrowed, it becomes
    // a message at /x carrying only the x subtree, and the current /draft stays put.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new', draft: 'seed' } }
    }
    const lateX = { updateDataModel: { surfaceId: 's', path: '/x', value: 'old' } }
    const batch = [entry(lateX, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([lateX, { updateDataModel: { surfaceId: 's', path: '/x', value: 'new' } }])
  })

  it('keeps the batch own writes intact through narrowing', () => {
    // The batch's root write initializes /draft, which the batch's later /x message never
    // carries: narrowing exists for retained historical writes, not the batch itself.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'old', draft: 'required' } }
    }
    const finalX = { updateDataModel: { surfaceId: 's', path: '/x', value: 'final' } }
    const batch = [entry(rootWrite, 1, 2), entry(finalX, 1, 3)]
    const entries = [entry(create, 0, 0), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([rootWrite, finalX])
  })

  it('keeps a historical write a batch path covers completely', () => {
    // The batch writes / and /x: the exact / overlap covers the retained root write, so it
    // stays intact and its draft survives instead of narrowing to /x.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new', draft: 'new' } }
    }
    const batchRoot = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'old', draft: 'old' } }
    }
    const batchX = { updateDataModel: { surfaceId: 's', path: '/x', value: 'final' } }
    const batch = [entry(batchRoot, 1, 2), entry(batchX, 1, 3)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([batchRoot, batchX, rootWrite])
  })

  it('preserves interior empty pointer segments', () => {
    // The renderer keeps an interior empty segment as a property name; the walk must too.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { obj: { '': { x: 'new' } } } }
    }
    const late = { updateDataModel: { surfaceId: 's', path: '/obj//x', value: 'old' } }
    const batch = [entry(late, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([late, { updateDataModel: { surfaceId: 's', path: '/obj//x', value: 'new' } }])
  })

  it('traverses array elements on the way to a subtree', () => {
    // The narrowed write carries the element's name, not undefined: the walk enters arrays by
    // their own indices.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { items: [{ name: 'new' }] } }
    }
    const late = { updateDataModel: { surfaceId: 's', path: '/items/0/name', value: 'old' } }
    const batch = [entry(late, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([late, { updateDataModel: { surfaceId: 's', path: '/items/0/name', value: 'new' } }])
  })

  it('drops a delivered write a trailing empty segment does not bound', () => {
    // /obj/ names an empty property under obj, not an ancestor of /obj/x: the unrelated seed
    // write leaves the slice instead of replaying over the user's typed value.
    const seed = { updateDataModel: { surfaceId: 's', path: '/obj/', value: 'seed' } }
    const late = { updateDataModel: { surfaceId: 's', path: '/obj/x', value: 'late' } }
    const batch = [entry(late, 1, 2)]
    const entries = [entry(create, 0, 0), entry(seed, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([late])
  })

  it('does not let a narrowed ancestor keep newer writes under its whole path', () => {
    // The root write replays narrowed to /x, so the coverage it extends is /x: the rank-3 /draft
    // write leaves the slice instead of resetting the user's typed value.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new', draft: 'seed' } }
    }
    const draftAgent = { updateDataModel: { surfaceId: 's', path: '/draft', value: 'agent' } }
    const lateX = { updateDataModel: { surfaceId: 's', path: '/x', value: 'old' } }
    const batch = [entry(lateX, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), entry(draftAgent, 3, 2), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(3), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([lateX, { updateDataModel: { surfaceId: 's', path: '/x', value: 'new' } }])
  })

  it('keeps a replacement generation initialization through narrowing', () => {
    // The slice preserves the initialization after the replacement create; narrowing must not
    // strip it again — the writes at and after the replayed create stay whole.
    const del = { deleteSurface: { surfaceId: 's' } }
    const replacement = { createSurface: { surfaceId: 's', dataModel: {} } }
    const init = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new', draft: 'required' } }
    }
    const lateX = { updateDataModel: { surfaceId: 's', path: '/x', value: 'old' } }
    const batch = [entry(lateX, 1, 2)]
    const entries = [
      entry(create, 0, 0),
      entry(del, 2, 1),
      entry(replacement, 3, 2),
      entry(init, 4, 3),
      ...batch
    ]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(4), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([lateX, del, replacement, init])
  })

  it('restores the conflicting ancestor when the historical subtree is scalar', () => {
    // The historical x is a string: the narrowed write restores it whole instead of emitting a
    // leaf deletion the setter would turn into an empty object.
    const rootWrite = { updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new' } } }
    const late = { updateDataModel: { surfaceId: 's', path: '/x/child', value: 'old' } }
    const batch = [entry(late, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    // The walk stops at the scalar x: the restoration emits at /x, the path it stopped on,
    // not at the batch path the setter would wrap in an object.
    const writes = narrowAncestorReplayWrites(sliced, batch, narrowAccessors)
    expect(writes.map((held) => held.value)).toEqual([
      late,
      { updateDataModel: { surfaceId: 's', path: '/x', value: 'new' } }
    ])
    // The emission replays through the real setter: /x ends the scalar the root write carried,
    // not the empty object a leaf deletion would leave behind.
    const processor = getA2uiProcessor('scalar-restore-session')
    feedA2uiMessages(
      'scalar-restore-session',
      [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's',
            catalogId: BASIC_CATALOG,
            components: [{ id: 'root', component: 'Text', text: 'x' }]
          }
        }
      ],
      rank(0)
    )
    feedA2uiMessages(
      'scalar-restore-session',
      writes.map((held) => ({ version: '1.0', ...(held.value as object) }) as A2uiWireMessage),
      rank(1)
    )
    expect(processor.getSurfaces().get('s')?.dataModel.get('/x')).toBe('new')
  })

  it('decodes pointer segments when reading the subtree', () => {
    // The renderer decodes ~1 and ~0; the walk must, or the narrowed write reads the encoded
    // segment as a property name and the subtree comes back undefined.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { 'a/b': 'new' } }
    }
    const late = { updateDataModel: { surfaceId: 's', path: '/a~1b', value: 'old' } }
    const batch = [entry(late, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    expect(
      narrowAncestorReplayWrites(sliced, batch, narrowAccessors).map((held) => held.value)
    ).toEqual([late, { updateDataModel: { surfaceId: 's', path: '/a~1b', value: 'new' } }])
  })

  it('keeps the live array entries when the batch index is out of range', () => {
    // The late batch reaches /items/3/name but the historical items array is shorter, so the walk
    // stops at the array. Emitting the whole historical array would replace the live entries past
    // the batch's path with older values, so the retained root write drops out of the replay.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { items: ['a', 'b', 'c'] } }
    }
    const lateWrite = {
      updateDataModel: { surfaceId: 's', path: '/items/3/name', value: 'late' }
    }
    const batch = [entry(lateWrite, 1, 2)]
    const entries = [entry(create, 0, 0), entry(rootWrite, 2, 1), ...batch]
    const sliced = a2uiReplaySlice(entries, rank(1), rank(2), batch, accessors)
    const writes = narrowAncestorReplayWrites(sliced, batch, narrowAccessors)
    expect(writes.map((held) => held.value)).toEqual([lateWrite])
    // Through the real setter, the live entries past the batch's path survive the replay.
    const processor = getA2uiProcessor('array-restore-session')
    feedA2uiMessages(
      'array-restore-session',
      [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 's',
            catalogId: BASIC_CATALOG,
            components: [{ id: 'root', component: 'Text', text: 'x' }],
            dataModel: { items: ['a', 'b', 'c', 'd', 'e'] }
          }
        }
      ],
      rank(0)
    )
    feedA2uiMessages(
      'array-restore-session',
      writes.map((held) => ({ version: '1.0', ...(held.value as object) }) as A2uiWireMessage),
      rank(1)
    )
    expect(processor.getSurfaces().get('s')?.dataModel.get('/items')).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e'
    ])
  })

  it('keeps a later write overlapping the path narrowing restores', () => {
    // The retained root write narrows to /x — the scalar the walk stopped on — not the batch's
    // /x/child. The affected set tracks /x, so the later /x/sibling write, which the batch path
    // alone would not overlap, stays in the replay instead of being dropped under the restore.
    const rootWrite = {
      updateDataModel: { surfaceId: 's', path: '/', value: { x: 'new', draft: 'seed' } }
    }
    const laterSibling = {
      updateDataModel: { surfaceId: 's', path: '/x/sibling', value: 'later' }
    }
    const lateChild = {
      updateDataModel: { surfaceId: 's', path: '/x/child', value: 'old' }
    }
    const batch = [entry(lateChild, 1, 2)]
    const entries = [
      entry(create, 0, 0),
      entry(rootWrite, 2, 1),
      entry(laterSibling, 3, 2),
      ...batch
    ]
    expect(
      a2uiReplaySlice(entries, rank(1), rank(3), batch, accessors).map((held) => held.value)
    ).toEqual([lateChild, rootWrite, laterSibling])
  })
})

describe('a2ui dead generation reconcile', () => {
  it('skips a replay whose delete already ended the appended generation', async () => {
    // create(0), delete(2) with the replacement and the /draft seed(4) all delivered, then the
    // user types: a late component-only update at rank 1 belongs to the dead generation —
    // replaying it would delete the live replacement and rebuild it over the user's edit.
    const processor = getA2uiProcessor('dead-generation-session')
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline'] },
          { id: 'headline', component: 'Text', text: { '@path': '/draft' } }
        ],
        dataModel: { draft: 'seed' }
      }
    }
    const lateComponent: A2uiWireMessage = {
      version: '1.0',
      updateComponents: { surfaceId: 'order_summary', components: [] }
    }
    const draftSeed: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'seed' }
    }
    const draftTyped: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'typed' }
    }
    feedA2uiMessages('dead-generation-session', [CREATE], rank(0))
    feedA2uiMessages('dead-generation-session', [DELETE_SURFACE, replacement], rank(2))
    feedA2uiMessages('dead-generation-session', [draftSeed], rank(4))
    // The user's edit writes the same model path a binder writes; it is not a log entry.
    processor.processMessagesWithErrors([draftTyped])
    feedA2uiMessages('dead-generation-session', [lateComponent], rank(1))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/draft')).toBe('typed')
  })

  it('recognizes a delivered delete at the watermark itself', () => {
    // The delete and its replacement create ride one fence at rank 2, so the watermark equals the
    // delete's rank. An older component update at rank 1 belongs to the ended generation: the guard
    // must count the delete at the watermark, or the replay rebuilds the replacement over the edit.
    const processor = getA2uiProcessor('watermark-delete-session')
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline'] },
          { id: 'headline', component: 'Text', text: { '@path': '/draft' } }
        ],
        dataModel: { draft: 'seed' }
      }
    }
    const lateComponent: A2uiWireMessage = {
      version: '1.0',
      updateComponents: { surfaceId: 'order_summary', components: [] }
    }
    const draftSeed: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'seed' }
    }
    feedA2uiMessages('watermark-delete-session', [CREATE], rank(0))
    feedA2uiMessages('watermark-delete-session', [DELETE_SURFACE, replacement, draftSeed], rank(2))
    // The user's edit writes the same model path a binder writes; it is not a log entry.
    processor.processMessagesWithErrors([
      {
        version: '1.0',
        updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'typed' }
      }
    ])
    feedA2uiMessages('watermark-delete-session', [lateComponent], rank(1))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/draft')).toBe('typed')
  })
})

describe('a2ui generation installation', () => {
  it('installs a replacement whose delete ran in the same batch', () => {
    // The fence carries delete then create at one rank: the queued delete runs before the
    // create, so the create installs — a later older delete must not reinstall the old
    // generation over it.
    const processor = getA2uiProcessor('batched-replacement-session')
    feedA2uiMessages('batched-replacement-session', [CREATE], rank(0))
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline'] },
          { id: 'headline', component: 'Text', text: { '@path': '/orderId' } }
        ],
        dataModel: { orderId: 'ORD-77' }
      }
    }
    feedA2uiMessages('batched-replacement-session', [DELETE_SURFACE, replacement], rank(2))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/orderId')).toBe('ORD-77')
    feedA2uiMessages('batched-replacement-session', [DELETE_SURFACE], rank(1))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/orderId')).toBe('ORD-77')
  })

  it('installs a rejected replacement when its delete arrives', () => {
    // Mount ranks 0, 2, 3, 1: the rank-2 create lands over the live old generation and fails
    // as a duplicate; the rank-1 delete must end the old generation and install the rejected
    // replacement with the writes ranked after it.
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline'] },
          { id: 'headline', component: 'Text', text: { '@path': '/orderId' } }
        ],
        dataModel: { orderId: 'ORD-77' }
      }
    }
    const stateUpdate: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/state', value: 'new' }
    }
    const processor = getA2uiProcessor('rejected-replacement-session')
    feedA2uiMessages('rejected-replacement-session', [CREATE], rank(0))
    feedA2uiMessages('rejected-replacement-session', [replacement], rank(2))
    feedA2uiMessages('rejected-replacement-session', [stateUpdate], rank(3))
    feedA2uiMessages('rejected-replacement-session', [DELETE_SURFACE], rank(1))
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toMatchObject({
      orderId: 'ORD-77',
      state: 'new'
    })
  })

  it('excludes queued writes that precede the installed create', async () => {
    // create(0) and delete(2) stay out of view. Virtualization mounts an update at rank 1 while
    // the surface is absent, then a replacement create at rank 3. The creation drain would replay
    // the queued update into the replacement before the duplicate create re-runs, overwriting the
    // replacement's initial value.
    const processor = getA2uiProcessor('drain-generation-session')
    const queuedUpdate: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/draft', value: 'stale' }
    }
    const replacement: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'order_summary',
        catalogId: BASIC_CATALOG,
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline'] },
          { id: 'headline', component: 'Text', text: { '@path': '/draft' } }
        ],
        dataModel: { draft: 'replacement' }
      }
    }
    feedA2uiMessages('drain-generation-session', [queuedUpdate], rank(1))
    feedA2uiMessages('drain-generation-session', [replacement], rank(3))
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/draft')).toBe(
      'replacement'
    )
  })
})

describe('a2ui snapshot pruning', () => {
  it('prunes own properties without touching the prototype or the saved model', () => {
    const protoWrite: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/__proto__/toString', value: 1 }
    }
    const nestedWrite: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/obj/x', value: 2 }
    }
    recordA2uiAtomFence('prune-proto-session', [CREATE], rank(0))
    saveA2uiClientModel(
      'prune-proto-session',
      'order_summary',
      { obj: { x: 'new' }, keep: 'kept' },
      rank(1),
      a2uiSessionGeneration('prune-proto-session')
    )
    recordA2uiAtomFence('prune-proto-session', [protoWrite, nestedWrite], rank(1))

    const handle = { feed: vi.fn(), post: vi.fn() }
    registerA2uiAtomFrame('prune-proto-session', 'order_summary', handle)
    const restore = handle.feed.mock.calls[0]![0]![3] as A2uiWireMessage & {
      updateDataModel?: { value?: unknown }
    }
    expect(restore.updateDataModel?.value).toEqual({ obj: {}, keep: 'kept' })
    // The intermediate walk never reached Object.prototype, and the saved model stayed whole.
    expect(typeof ({} as Record<string, unknown>).toString).toBe('function')
    const stored = a2uiClientModel('prune-proto-session', 'order_summary')
    expect(stored?.model).toEqual({ obj: { x: 'new' }, keep: 'kept' })
  })
})

describe('a2ui retired processor callback', () => {
  it('rejects a replay callback owned by a released processor', async () => {
    // The create schedules the replay microtask; the session releases and a fresh processor
    // takes the ID with an update queued. The retired callback must not drain its queue.
    const retired = getA2uiProcessor('retired-session')
    feedA2uiMessages('retired-session', [CREATE], rank(0))
    releaseA2uiSession('retired-session')
    const fresh = getA2uiProcessor('retired-session')
    expect(fresh).not.toBe(retired)
    feedA2uiMessages('retired-session', [UPDATE_DATA_MODEL], rank(1))
    feedA2uiMessages('retired-session', [CREATE], rank(0))
    await Promise.resolve()
    expect(fresh.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-9'
    })
  })
})
