import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { inviteQuiboMember } from './org-invite-member'

type Call = { method: string; args: unknown[] }

async function inviteWith(
  answer: (call: Call, res: ServerResponse) => void,
  memberId?: string
): Promise<{ result: unknown; calls: Call[] }> {
  const root = await mkdtemp(join(tmpdir(), 'quibo-invite-member-'))
  const calls: Call[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const call = JSON.parse(raw)
      calls.push(call)
      answer(call, res)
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
    const args = { orgName: 'Acme', name: 'Sam Sample', role: 'member' as const, memberId }
    return { result: await inviteQuiboMember(args, root), calls }
  } finally {
    server.close()
    await rm(root, { recursive: true, force: true })
  }
}

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

it('keeps the member it added when no code could be made, and never adds a second one', async () => {
  const refused = await inviteWith(({ method }, res) =>
    method === 'members.add'
      ? send(res, 200, { result: { id: 'm7' } })
      : send(res, 403, { error: { message: 'no' } })
  )
  expect(refused.result).toMatchObject({ ok: false, memberId: 'm7' })

  const again = await inviteWith(
    (_call, res) => send(res, 200, { result: { login: 'quibo_m7', password: 'once' } }),
    'm7'
  )
  expect(again.calls).toEqual([
    { method: 'members.createLogin', args: ['m7', { inviteHours: 72, reset: true }] }
  ])
  expect(again.result).toEqual({ ok: true, memberId: 'm7', login: 'quibo_m7', code: 'once' })

  // The request arrived, so the member may exist.
  const dropped = await inviteWith((_call, res) => res.socket?.destroy())
  expect(dropped.result).toEqual({ ok: false, unconfirmed: true })
})
