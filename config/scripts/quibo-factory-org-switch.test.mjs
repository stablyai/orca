import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { createNeedsOmarAlerts } from '../../resources/plugins/launch/quibo.quibo-factory/worker/alerts.mjs'
import { createEngineSource } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine.mjs'
import { registerEngineActions } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-actions.mjs'
import { registerNeedsOmar } from '../../resources/plugins/launch/quibo.quibo-factory/worker/needs-omar.mjs'

/** Answers only the handshake, which is all a client needs to come online. */
async function startFakeEngine() {
  const server = createServer((_, response) => response.end(JSON.stringify({ protocol: 1 })))
  const events = new WebSocketServer({ server })
  events.on('connection', (socket) => socket.send('{"type":"ready","sequence":0}'))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const close = () => {
    events.clients.forEach((socket) => socket.terminate())
    server.closeAllConnections()
    server.close()
  }
  return { url: `http://127.0.0.1:${server.address().port}`, close }
}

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

  it('drops the previous engine client on a switch and reports a new revision', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quibo-org-switch-'))
    const tokenFile = join(dir, 'token')
    await writeFile(tokenFile, 'token', { mode: 0o600 })
    const engines = [await startFakeEngine(), await startFakeEngine()]
    let url = engines[0].url
    const source = createEngineSource({
      settings: { get: async (key) => (key === 'engineUrl' ? url : tokenFile) }
    })
    try {
      const states = []
      source.onState((state) => states.push(state))
      await source.client()
      states.length = 0
      const before = source.revision()

      url = engines[1].url
      await source.client()

      expect(states).toEqual(['connecting', 'online'])
      expect(source.revision()).toBe(before + 1)
    } finally {
      url = ''
      await source.client()
      engines.forEach((engine) => engine.close())
      await rm(dir, { recursive: true, force: true })
    }
  })
})
