import { describe, expect, it } from 'vitest'
import { createNeedsOmarAlerts } from '../../resources/plugins/launch/quibo.quibo-factory/worker/alerts.mjs'
import { registerEngineActions } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-actions.mjs'
import { registerNeedsOmar } from '../../resources/plugins/launch/quibo.quibo-factory/worker/needs-omar.mjs'

// Card ids such as T-1 exist in every organisation.
describe('quibo-factory organisation switch', () => {
  it('refuses an action from a board that showed another organisation', async () => {
    const handlers = new Map()
    const launched = []
    const client = {
      tickets: { list: async () => [{ id: 'b-ticket', number: 1 }] },
      dispatcher: { launch: async (id) => launched.push(id) }
    }
    registerEngineActions(
      { panels: { handle: (name, handler) => handlers.set(name, handler) } },
      { client: async () => client, organisation: async () => 'org-b' }
    )
    const launch = (organisation) =>
      handlers.get('engine-launch')({ ticketId: 'T-1', organisation })

    expect(await launch('org-a')).toMatchObject({ ok: false })
    expect(launched).toEqual([])
    await launch('org-b')
    expect(launched).toEqual(['b-ticket'])
  })

  it('does not let one organisation silence the same card in another', async () => {
    const stored = new Map()
    const sent = []
    const orca = {
      host: { has: () => true, call: async (_method, params) => sent.push(params.title) },
      settings: { get: async () => false },
      storage: {
        get: async (key) => stored.get(key) ?? null,
        set: async (key, value) => void stored.set(key, value)
      }
    }
    const read = async (organisation, keys) => {
      const items = keys.map((key) => ({ key, title: `${organisation} ${key}`, detail: '' }))
      const failed = { factory: false, agents: false }
      await createNeedsOmarAlerts(orca, async () => ({ organisation, items, failed }))()
    }

    await read('org-a', [])
    await read('org-b', [])
    await read('org-a', ['ticket:T-1'])
    await read('org-b', ['ticket:T-1'])

    expect(sent).toEqual(['org-a ticket:T-1', 'org-b ticket:T-1'])
  })

  it('keeps the last loaded tickets to the organisation they came from', async () => {
    let organisation = 'org-a'
    let offline = false
    const handlers = new Map()
    const orca = {
      panels: { handle: (name, handler) => handlers.set(name, handler) },
      settings: { get: async () => '' },
      storage: { get: async () => null, set: async () => {} },
      host: { has: () => false, call: async () => null }
    }
    const openTickets = async () => {
      if (offline) {
        throw new Error('offline')
      }
      const body = { humanGates: ['merge'] }
      const row = { id: 'T-1', title: 'org-a card', phase: 'review', body }
      return { tickets: async () => [row], close: async () => {} }
    }
    registerNeedsOmar(orca, openTickets, {
      client: async () => null,
      organisation: async () => organisation
    })
    const tickets = async () =>
      (await handlers.get('needs-omar')()).items.filter((item) => item.key.startsWith('ticket:'))

    expect(await tickets()).toHaveLength(1)
    offline = true
    expect(await tickets()).toHaveLength(1)
    organisation = 'org-b'
    expect(await tickets()).toEqual([])
  })
})
