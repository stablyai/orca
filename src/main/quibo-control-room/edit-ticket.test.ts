import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { editQuiboTicket } from './edit-ticket'

it('never writes over a text someone else changed since the person read it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quibo-edit-ticket-'))
  const updates: unknown[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const { method, args } = JSON.parse(raw)
      if (method === 'tickets.update') {
        updates.push(args)
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ result: { version: 7, title: 'Label parts', body: 'New text' } }))
    })
  })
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
    const ticket = { orgName: 'Acme', ticketId: 't1' }

    const overtaken = { ...ticket, body: { from: 'Old text', to: 'Mine' } }
    expect(await editQuiboTicket(overtaken, root)).toMatchObject({ ok: false })
    expect(updates).toEqual([])

    // The other text may have changed: this edit does not touch it.
    const title = { from: 'Label parts', to: 'Label the parts' }
    expect(await editQuiboTicket({ ...ticket, title }, root)).toEqual({ ok: true })
    expect(updates).toEqual([['t1', 7, { title: 'Label the parts' }]])
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
})
