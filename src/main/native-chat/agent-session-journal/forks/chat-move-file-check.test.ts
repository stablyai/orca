import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checkReceivedChat } from './chat-move-file-check'

const folders: string[] = []
afterEach(() => Promise.all(folders.splice(0).map((path) => rm(path, { recursive: true }))))

const row = (uuid: string) => ({
  itemId: `claude:chat:${uuid}`,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
  observedAt: 1,
  ownerFence: 0
})
const upload = { uploadId: '10000000-0000-0000-0000-000000000001', name: 'image.png', size: 3 }

async function receive(change: { lines?: unknown[]; entry?: object; sha256?: string }) {
  const folder = await mkdtemp(join(tmpdir(), 'chat-check-'))
  folders.push(folder)
  const lines = change.lines ?? [
    { version: 1, sessionId: 'chat', installationId: 'machine' },
    row('a'),
    row('b'),
    { rows: 2 },
    { resumed: false, cards: [] }
  ]
  const rows = Buffer.from(lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
  const root = '/elsewhere/agent-session-attachments'
  const entries = [{ ...upload, ...change.entry }]
  const index = Buffer.from(
    JSON.stringify({ root, windows: false, rowBytes: rows.length, entries })
  )
  const length = Buffer.alloc(4)
  length.writeUInt32LE(index.length)
  const bytes = Buffer.concat([rows, Buffer.from('png'), index, length])
  const path = join(folder, 'in')
  await writeFile(path, bytes)
  const sha256 = change.sha256 ?? createHash('sha256').update(bytes).digest('hex')
  const file = { id: randomUUID(), byteLength: bytes.length, sha256 }
  return { folder, chat: { path, file, sessionId: 'chat', installationId: 'machine' } }
}

// The last word before a bot's move is decided; what it lets through has to import after that.
it('passes a chat that can be installed and writes nothing', async () => {
  const { folder, chat } = await receive({})
  expect(() => checkReceivedChat(chat)).not.toThrow()
  expect(await readdir(folder)).toEqual(['in'])
})

it('refuses a chat its import would refuse, though its checksum fits', async () => {
  const header = { version: 1, sessionId: 'chat', installationId: 'machine' }
  const end = { resumed: false, cards: [] }
  for (const change of [
    { sha256: '0'.repeat(64) },
    { lines: [{ ...header, version: 2 }, { rows: 0 }, end] },
    { lines: [{ ...header, sessionId: 'another' }, { rows: 0 }, end] },
    { lines: [header, { ...row('a'), ownerFence: 1 }, { rows: 1 }, end] },
    { lines: [header, row('a'), row('a'), { rows: 2 }, end] },
    { lines: [header, row('a'), { rows: 2 }, end] },
    { lines: [header, row('a')] },
    { entry: { name: '../outside.png' } },
    { entry: { size: 2 } }
  ]) {
    const { chat } = await receive(change)
    expect(() => checkReceivedChat(chat), JSON.stringify(change)).toThrow()
  }
})
