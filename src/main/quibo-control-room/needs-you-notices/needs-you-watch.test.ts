import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { createNeedsYouWatch } from './needs-you-watch'

const ticket = (id: string, number: number, status: string, more = {}) => ({
  id,
  number,
  title: `Ticket ${number}`,
  status,
  updatedAt: '2026-01-05T09:00:00.000Z',
  ...more
})

it('tells once about each ticket that starts to wait for a person', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quibo-needs-you-'))
  let tickets = [ticket('a', 1, 'needs-owner'), ticket('b', 2, 'running')]
  let approvals: object[] = []
  let failing = false
  let reads = 0
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const listsTickets = body.includes('tickets.list')
      reads += listsTickets ? 1 : 0
      response.writeHead(failing ? 500 : 200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ result: listsTickets ? tickets : approvals }))
    })
  })
  const events = new WebSocketServer({ server, path: '/events' })
  events.on('connection', (client) => client.send('{}'))
  const announce = async (): Promise<void> => {
    const before = reads
    events.clients.forEach((client) => client.send('{}'))
    await vi.waitFor(() => expect(reads).toBeGreaterThan(before))
  }
  const news: string[] = []
  const watch = createNeedsYouWatch(
    (org, items) =>
      news.push(...items.map(({ label, detail }) => [org, label, detail].join(' | '))),
    root
  )
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = address && typeof address !== 'string' ? address.port : 0
    const settings = join(root, 'plugins-data', 'quibo.quibo-factory')
    const engineTokenFile = join(root, 'token')
    await mkdir(settings, { recursive: true })
    await writeFile(engineTokenFile, 'token', { mode: 0o600 })
    const org = { name: 'Acme', engineUrl: `http://127.0.0.1:${port}`, engineTokenFile }
    await writeFile(join(settings, 'settings.json'), JSON.stringify({ organisations: [org] }))

    await watch.refresh()
    await watch.refresh()
    await vi.waitFor(() => expect(events.clients.size).toBe(1))
    await vi.waitFor(() => expect(reads).toBe(1))

    failing = true
    await announce()
    failing = false
    tickets = [
      ticket('a', 1, 'needs-owner'),
      ticket('b', 2, 'needs-approval'),
      ticket('c', 3, 'needs-owner', { heldBy: 'other-tool' })
    ]
    approvals = [{ id: 'x', ticketId: 'b', decision: 'pending', summary: 'Approve the spec' }]
    await announce()
    await vi.waitFor(() => expect(news).toEqual(['Acme | T-2 · Ticket 2 | Approve the spec']))
    await announce()

    tickets = [ticket('a', 1, 'running'), ticket('b', 2, 'needs-approval')]
    await announce()
    tickets = [ticket('a', 1, 'needs-owner', { reason: 'Which key?' }), tickets[1]]
    await announce()
    await vi.waitFor(() => expect(news.slice(1)).toEqual(['Acme | T-1 · Ticket 1 | Which key?']))
  } finally {
    watch.stop()
    events.clients.forEach((client) => client.terminate())
    events.close()
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})
