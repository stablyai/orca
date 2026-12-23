import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createQuiboTicket } from './org-create-ticket'

const TICKET = { orgName: 'Acme', projectId: 'p1', title: 'Label the spare parts', body: '' }

async function createWith(answer: RequestListener) {
  const root = await mkdtemp(join(tmpdir(), 'quibo-create-ticket-'))
  const server = createServer(answer)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    const port = address && typeof address !== 'string' ? address.port : 0
    const settings = join(root, 'plugins-data', 'quibo.quibo-factory')
    const engineTokenFile = join(root, 'token')
    await mkdir(settings, { recursive: true })
    await writeFile(engineTokenFile, 'token', { mode: 0o600 })
    const org = { name: 'Acme', engineUrl: `http://127.0.0.1:${port}`, engineTokenFile }
    await writeFile(join(settings, 'settings.json'), JSON.stringify({ organisations: [org] }))
    return await createQuiboTicket(TICKET, root)
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
}

it('says a ticket was refused only when the engine refused it', async () => {
  const refused = await createWith((_req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Viewers cannot create tickets' } }))
  })
  expect(refused).toEqual({ ok: false, error: 'Viewers cannot create tickets' })

  // The request arrived, so the ticket may exist; saying "not added" would invite a second one.
  const dropped = await createWith((req) => req.on('end', () => req.socket.destroy()).resume())
  expect(dropped).toEqual({ ok: false, unconfirmed: true })
})
