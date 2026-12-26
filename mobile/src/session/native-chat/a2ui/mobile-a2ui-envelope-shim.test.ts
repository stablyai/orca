// The v1.0 wire against the vendor's v0.9 engine: web_core matches the catalog by exact string,
// DEFAULT_CATALOG_COMPATIBILITY['1.0'] admits only '1.0' catalogs, and the v0.9 wire's
// createSurface is strict-bare — components and dataModel ride their own updates (the vendor's
// journal.ts envelope shape). The shim is that whole translation, pure and headless.
import { describe, expect, it, vi } from 'vitest'
import { basicCatalog, createA2UIEngine } from '@genui/a2ui-react-native'
import type { A2uiWireMessage } from '../../../../../src/shared/native-chat/a2ui/native-chat-a2ui-schemas'
import { mobileA2uiEnvelopeShim } from './mobile-a2ui-envelope-shim'

// The vendor's component graph imports react-native at module scope; nothing here renders.
vi.mock('react-native', () => ({}))

const V1_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const V0_9_CATALOG_ID = 'https://a2ui.org/specification/v0_9/basic_catalog.json'

const ORDER_SURFACE: A2uiWireMessage = {
  version: '1.0',
  createSurface: {
    surfaceId: 'order_summary',
    catalogId: V1_CATALOG_ID,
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

describe('mobile a2ui envelope shim', () => {
  it('splits a v1.0 createSurface into the v0.9 wire\u2019s bare surface, components and data model', () => {
    const shimmed = mobileA2uiEnvelopeShim(ORDER_SURFACE)
    expect(shimmed).toHaveLength(3)
    expect(shimmed[0]).toEqual({
      version: 'v0.9',
      createSurface: { surfaceId: 'order_summary', catalogId: V0_9_CATALOG_ID }
    })
    // The components ride with their bindings rewritten: v0.9's strict schemas name path/call.
    expect(shimmed[1]).toEqual({
      version: 'v0.9',
      updateComponents: {
        surfaceId: 'order_summary',
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
          { id: 'headline', component: 'Text', text: { path: '/summaryText' } },
          {
            id: 'confirm_btn',
            component: 'Button',
            child: 'confirm_label',
            action: {
              event: {
                name: 'confirm_order',
                context: { orderId: { path: '/orderId' } }
              }
            }
          },
          { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
        ]
      }
    })
    expect(shimmed[2]).toEqual({
      version: 'v0.9',
      updateDataModel: {
        surfaceId: 'order_summary',
        path: '/',
        value: ORDER_SURFACE.createSurface?.dataModel
      }
    })
  })

  it('carries theme and sendDataModel through the create-split when present', () => {
    const themed: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'themed',
        catalogId: V1_CATALOG_ID,
        theme: { primaryColor: '#FF0000' },
        sendDataModel: true,
        components: [{ id: 'root', component: 'Text', text: 'hi' }],
        dataModel: { note: 'x' }
      }
    }
    const shimmed = mobileA2uiEnvelopeShim(themed)
    expect(shimmed).toHaveLength(3)
    expect(shimmed[0]).toEqual({
      version: 'v0.9',
      createSurface: {
        surfaceId: 'themed',
        catalogId: V0_9_CATALOG_ID,
        theme: { primaryColor: '#FF0000' },
        sendDataModel: true
      }
    })
    // Spread-when-defined: an absent pair leaves no undefined keys on the bare split.
    expect(Object.keys(mobileA2uiEnvelopeShim(ORDER_SURFACE)[0].createSurface ?? {})).toEqual([
      'surfaceId',
      'catalogId'
    ])
  })

  it('passes updateComponents through, rewriting only the version', () => {
    const update: A2uiWireMessage = {
      version: '1.0',
      updateComponents: {
        surfaceId: 'order_summary',
        components: [{ id: 'headline', component: 'Text', text: 'done' }]
      }
    }
    expect(mobileA2uiEnvelopeShim(update)).toEqual([
      { version: 'v0.9', updateComponents: update.updateComponents }
    ])
  })

  it('passes updateDataModel and deleteSurface through, rewriting only the version', () => {
    const data: A2uiWireMessage = {
      version: '1.0',
      updateDataModel: { surfaceId: 'order_summary', path: '/', value: { orderId: 'ORD-9' } }
    }
    const deleteEnvelope: A2uiWireMessage = {
      version: '1.0',
      deleteSurface: { surfaceId: 's1' }
    }
    expect(mobileA2uiEnvelopeShim(data)).toEqual([
      { version: 'v0.9', updateDataModel: data.updateDataModel }
    ])
    expect(mobileA2uiEnvelopeShim(deleteEnvelope)).toEqual([
      { version: 'v0.9', deleteSurface: { surfaceId: 's1' } }
    ])
  })

  it('rewrites bindings inside a later-turn updateComponents, @path and @call alike', () => {
    const update: A2uiWireMessage = {
      version: '1.0',
      updateComponents: {
        surfaceId: 's1',
        components: [
          {
            id: 't',
            component: 'Text',
            text: { '@call': 'format', args: { value: { '@path': '/v' } } }
          }
        ]
      }
    }
    expect(mobileA2uiEnvelopeShim(update)).toEqual([
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 's1',
          components: [
            {
              id: 't',
              component: 'Text',
              text: { call: 'format', args: { value: { path: '/v' } } }
            }
          ]
        }
      }
    ])
  })

  it('leaves a vendor-native v0.9 envelope untouched', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the v0.9 envelope is the shim's input by design; the wire type is v1.0-shaped.
    const v09 = {
      version: 'v0.9',
      createSurface: { surfaceId: 'order_summary', catalogId: V0_9_CATALOG_ID }
    } as A2uiWireMessage
    expect(mobileA2uiEnvelopeShim(v09)).toEqual([v09])
  })

  it('rewrites only the known v1_0 catalog URL, not any catalogId', () => {
    const custom: A2uiWireMessage = {
      version: '1.0',
      createSurface: {
        surfaceId: 'custom',
        catalogId: 'https://example.com/custom-catalog.json',
        components: []
      }
    }
    expect(mobileA2uiEnvelopeShim(custom)).toEqual([
      {
        version: 'v0.9',
        createSurface: {
          surfaceId: 'custom',
          catalogId: 'https://example.com/custom-catalog.json'
        }
      }
    ])
  })

  it('feeds the engine without "Catalog not found", where the raw v1.0 envelope does not', () => {
    const engine = createA2UIEngine({ catalogs: [basicCatalog] })
    engine.applyEnvelopes(mobileA2uiEnvelopeShim(ORDER_SURFACE))
    expect(engine.getSnapshot().surfaceIds).toContain('order_summary')
    expect(engine.getErrors()).toEqual([])

    // The control: unshimmed, the v1_0 catalogId misses the vendor catalog's exact-string match.
    const rawEngine = createA2UIEngine({ catalogs: [basicCatalog] })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the control feeds the raw v1.0 wire on purpose; never is the deliberate way past the v0.9 envelope type.
    rawEngine.applyEnvelopes([ORDER_SURFACE as never])
    expect(rawEngine.getErrors().some((error) => error.message.includes('Catalog not found'))).toBe(
      true
    )
  })
})
