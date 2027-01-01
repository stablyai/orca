import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { ChatMoveReader, ChatMoveWriter } from './chat-move-rows'

const folders: string[] = []
afterEach(() => Promise.all(folders.splice(0).map((path) => rm(path, { recursive: true }))))
const folder = async () => {
  const path = await mkdtemp(join(tmpdir(), 'chat-items-'))
  folders.push(path)
  return path
}

// Else a link in the chat opens another bot's item, and an answer goes to another question.
it("reads a moved chat with its bot's items as they are called here", async () => {
  const path = join(await folder(), 'in')
  const text = 'See [Plan](item:3) and [PR](item:9), item 3'
  const note = {
    kind: 'bot-item-note',
    noteId: 'e7',
    by: { kind: 'chat', chatId: 'old-chat', title: null },
    entries: [
      {
        uid: 'i',
        number: 3,
        title: 'Plan',
        status: 'working',
        event: 'commented',
        text,
        question: { id: 'e7', text: '[PR](item:9)?' }
      }
    ]
  }
  const row = (id: string, body: object) => ({ itemId: id, body, observedAt: 1, ownerFence: 0 })
  const message = (said: string) => ({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: said }]
  })
  const lines = [
    { version: 1, sessionId: 'chat', installationId: 'machine' },
    row('orca:says', message(text)),
    row('orca:note', note),
    { rows: 2 }
  ]
  const bytes = Buffer.from(lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
  await writeFile(path, bytes)
  const names = new Map<string, string[]>()
  const reader = new ChatMoveReader(
    {
      path,
      file: { id: '', byteLength: bytes.length, sha256: '' },
      movedFrom: { sessionId: 'chat', installationId: 'machine', label: 'Laptop' },
      assets: {
        rowBytes: bytes.length,
        files: [],
        paths: { root: '/old', windows: false, names }
      },
      items: { ids: { 'old-chat': 'new-chat' }, numbers: { 3: 5 }, events: 100 }
    },
    '/here'
  )
  try {
    const read = [1, 2].map(() => {
      const body = reader.next(10_000)?.body
      reader.acceptRow()
      return body
    })
    const here = 'See [Plan](item:5) and PR (item 9), item 3'
    const question = { id: 'e107', text: 'PR (item 9)?' }
    expect(read).toEqual([
      message(here),
      {
        ...note,
        by: { ...note.by, chatId: 'new-chat' },
        entries: [{ ...note.entries[0], number: 5, text: here, question }]
      }
    ])
  } finally {
    reader.close()
  }
})

it("sends the files of its bot's items that the chat holds, and no other chat's", async () => {
  const path = join(await folder(), 'chat-moves', 'out')
  await mkdir(join(path, '..'))
  const db = new Database(':memory:')
  try {
    db.exec(`CREATE TABLE agent_session_attachment_claims (upload_id TEXT, session_id TEXT);
      INSERT INTO agent_session_attachment_claims VALUES ('held', 'chat'), ('another', 'other')`)
    const source = { path, sessionId: 'chat', installationId: 'machine' }
    const uploads = ['held', 'another']
    const queue = { resumed: false, cards: [] }
    const writer = new ChatMoveWriter({ ...source, uploads }, queue, db)
    try {
      const end = writer.write({ kind: 'complete', count: 0, lastItemId: null })
      expect('refs' in end && [...end.refs!.uploads]).toEqual(['held'])
    } finally {
      writer.close()
    }
  } finally {
    db.close()
  }
})
