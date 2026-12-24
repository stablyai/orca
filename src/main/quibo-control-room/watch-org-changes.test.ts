import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { watchQuiboOrgChanges } from './watch-org-changes'

it('reports changes across a lost connection, and nothing once stopped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quibo-watch-org-'))
  const engine = new WebSocketServer({ port: 0, host: '127.0.0.1', path: '/events' })
  const tokens: (string | undefined)[] = []
  engine.on('connection', (client, request) => {
    tokens.push(request.headers.authorization)
    client.send(JSON.stringify({ type: 'ready', sequence: 7 }))
  })
  const announce = (): void =>
    engine.clients.forEach((client) => client.send(JSON.stringify({ type: 'event' })))
  const stop = new AbortController()
  try {
    await vi.waitFor(() => expect(engine.address()).not.toBeNull())
    const address = engine.address()
    const port = address && typeof address !== 'string' ? address.port : 0
    const settings = join(root, 'plugins-data', 'quibo.quibo-factory')
    const engineTokenFile = join(root, 'token')
    await mkdir(settings, { recursive: true })
    await writeFile(engineTokenFile, 'token', { mode: 0o600 })
    const org = { name: 'Acme', engineUrl: `http://127.0.0.1:${port}`, engineTokenFile }
    await writeFile(join(settings, 'settings.json'), JSON.stringify({ organisations: [org] }))

    let changes = 0
    const watching = watchQuiboOrgChanges('Acme', () => changes++, stop.signal, root)
    await vi.waitFor(() => expect(changes).toBe(1))
    announce()
    await vi.waitFor(() => expect(changes).toBe(2))

    // What happened while it was away is unknown, so coming back counts as a change.
    engine.clients.forEach((client) => client.terminate())
    await vi.waitFor(() => expect(changes).toBe(3), { timeout: 5_000 })
    expect(tokens).toEqual(['Bearer token', 'Bearer token'])

    stop.abort()
    await watching
    await vi.waitFor(() => expect(engine.clients.size).toBe(0))
    expect(changes).toBe(3)
  } finally {
    stop.abort()
    engine.close()
    await rm(root, { recursive: true, force: true })
  }
})
