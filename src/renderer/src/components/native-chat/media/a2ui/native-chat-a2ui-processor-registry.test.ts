// The registry owns every per-session a2ui state, so the release the session lifecycle calls
// takes all of it with it: the processor disposed (its surfaces torn down), the registry entry
// gone, and the sender the delegating action handler reads at action time dropped with them.
import { describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
  feedA2uiMessages,
  getA2uiProcessor,
  releaseA2uiSession,
  setA2uiActionSender
} from './native-chat-a2ui-processor-registry'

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
    feedA2uiMessages('pending-order-session', [updateDataModelWith('ORD-B')], 2)
    feedA2uiMessages('pending-order-session', [updateDataModelWith('ORD-A')], 1)
    expect(processor.getSurfaces().has('order_summary')).toBe(false)

    feedA2uiMessages('pending-order-session', [CREATE], 0)
    await Promise.resolve()
    expect(processor.getSurfaces().get('order_summary')?.dataModel.get('/')).toEqual({
      orderId: 'ORD-B'
    })
  })
})
