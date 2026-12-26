// The registry owns every per-session a2ui state, so the release the session lifecycle calls
// takes all of it with it: the processor disposed (its surfaces torn down), the registry entry
// gone, and the sender the delegating action handler reads at action time dropped with them.
import { describe, expect, it, vi } from 'vitest'
import type { A2uiWireMessage } from '../../../../../../shared/native-chat/a2ui/native-chat-a2ui-schemas'
import {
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
})
