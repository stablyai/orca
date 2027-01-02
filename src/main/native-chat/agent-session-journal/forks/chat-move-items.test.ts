import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { movedUploadIds } from './chat-move-paths'
import { ChatMoveReader, ChatMoveWriter } from './chat-move-rows'

const HERE = resolve('/here')
const folders: string[] = []
afterEach(() => Promise.all(folders.splice(0).map((path) => rm(path, { recursive: true }))))
const folder = async () => {
  const path = await mkdtemp(join(tmpdir(), 'chat-items-'))
  folders.push(path)
  return path
}

// Else an answer goes to another question, and a comment's picture is looked for on the old computer.
it("reads a moved chat with its bot's items as they are called here", async () => {
  const path = join(await folder(), 'in')
  const text = 'See [Plan](item:3) and [PR](item:9), item 3'
  const upload = '10000000-0000-0000-0000-000000000001'
  const ids = movedUploadIds('move', [upload])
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
        images: [
          { path: `/old/agent-session-attachments/${upload}/a.png`, name: 'a.png', bytes: 1 }
        ],
        question: {
          id: 'e7',
          text: `[PR](item:9) /old/agent-session-attachments/${upload}/a.png`
        }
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
  const names = new Map([[upload, ['a.png']]])
  const reader = new ChatMoveReader(
    {
      path,
      file: { id: '', byteLength: bytes.length, sha256: '' },
      movedFrom: { sessionId: 'chat', installationId: 'machine', label: 'Laptop' },
      assets: {
        rowBytes: bytes.length,
        files: [],
        paths: { root: '/old/agent-session-attachments', windows: false, names, ids }
      },
      items: { ids: { 'old-chat': 'new-chat' }, numbers: { 3: 5 }, events: 100 }
    },
    HERE
  )
  try {
    const read = [1, 2].map(() => {
      const body = reader.next(10_000)?.body
      reader.acceptRow()
      return body
    })
    const image = [HERE, ids.get(upload), 'a.png'].join(sep)
    const question = { id: 'e107', text: `[PR](item:9) ${image}` }
    const images = [{ path: image, name: 'a.png', bytes: 1 }]
    expect(read).toEqual([
      message(text),
      {
        ...note,
        by: { ...note.by, chatId: 'new-chat' },
        entries: [{ ...note.entries[0], number: 5, images, question }]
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
