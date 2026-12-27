import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  truncate,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botSentFilesOf } from '#shared/bots/connectors/bot-sent-files-card'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { measureHistoryItem } from '../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { boundedFrameItem } from '../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frame-item'
import { HOST_TEST_SESSION as CHAT } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import Database from '../../sqlite/sync-database'
import { noteSentFiles, sendingFile, stageSentFile, takeStagedFiles } from './bot-note-sent-files'

let rig: QueuedMessageTestRig
let storeRoot: string
let work: string

function claims(): { upload_id: string; session_id: string }[] {
  const db = new Database(join(rig.root, 'agent-session-domain.db'), { readonly: true })
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two columns this query names
    return db
      .prepare('SELECT upload_id, session_id FROM agent_session_attachment_claims')
      .all() as never
  } finally {
    db.close()
  }
}

beforeEach(async () => {
  rig = await createQueuedMessageTestRig()
  await rig.workingSend()
  setStructuredAgentSessionHost(rig.host)
  storeRoot = agentSessionAttachmentStoreRoot(rig.root)
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(storeRoot, {
      hasSession: () => true,
      claimingSessions: async (id) =>
        claims().flatMap((claim) => (claim.upload_id === id ? [claim.session_id] : []))
    })
  )
  work = join(rig.root, 'work')
  await mkdir(work)
})

afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

async function written(name: string, text: string) {
  await writeFile(join(work, name), text)
  return sendingFile(join(work, name))
}

async function rows() {
  const history = await rig.host.history({ sessionId: CHAT, direction: 'tail' })
  return (history.ok ? history.page.items : []).filter(
    ({ body }) => body.kind === 'status' && botSentFilesOf(body)
  )
}

const sentOf = (row: Awaited<ReturnType<typeof rows>>[number]) =>
  row.body.kind === 'status' ? botSentFilesOf(row.body)! : null

// Unclaimed, the copies are swept after a week while the chat still shows their cards.
it('keeps one claimed copy of a sent file across a repeated note and a restart', async () => {
  const sent = { id: 'reply-1', text: 'Both.', files: [await written('harbor.html', 'Harbor map')] }
  await noteSentFiles(CHAT, sent)
  await noteSentFiles(CHAT, sent)
  await rm(work, { recursive: true })
  await rig.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(rig.host)

  const [row, ...more] = await rows()
  expect(more).toEqual([])
  expect(row!.body).toMatchObject({ text: 'Both.\n\nSent harbor.html' })
  const { words, files } = sentOf(row!)!
  expect(words).toBe('Both.')
  expect(await readFile(files[0]!.path!, 'utf8')).toBe('Harbor map')
  const upload = basename(dirname(files[0]!.path!))
  expect(claims()).toEqual([{ upload_id: upload, session_id: CHAT }])
  expect(await readdir(storeRoot)).toEqual([upload])

  await noteSentFiles(CHAT, { id: 'reply-1b', files: [await sendingFile(files[0]!.path!)] })
  expect(sentOf((await rows()).at(-1)!)!.files).toEqual(files)
  expect(await readdir(storeRoot)).toEqual([upload])
})

it('keeps no content that was not sent, or that another chat holds', async () => {
  const grown = await written('tides.log', 'low')
  await appendFile(grown.path, ' high')
  await writeFile(join(rig.root, 'private.txt'), 'elsewhere')
  // Windows needs a privilege to make a link; a folder has no content to keep either.
  await (process.platform === 'win32'
    ? mkdir(join(work, 'link.txt'))
    : symlink(join(rig.root, 'private.txt'), join(work, 'link.txt')))
  const other = join(storeRoot, '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01')
  await mkdir(other, { recursive: true })
  await writeFile(join(other, 'other.txt'), 'another chat')
  const big = await written('big.mov', '')
  await truncate(big.path, 50 * 1024 * 1024 + 1)

  await noteSentFiles(CHAT, {
    id: 'reply-2',
    files: [
      grown,
      await sendingFile(join(work, 'link.txt')),
      await sendingFile(join(other, 'other.txt')),
      await sendingFile(big.path)
    ]
  })

  expect(sentOf((await rows())[0]!)!.files).toEqual([
    { name: 'tides.log' },
    { name: 'link.txt' },
    { name: 'other.txt' },
    { name: 'big.mov' }
  ])
  expect(await readdir(storeRoot)).toEqual([basename(other)])
})

it('leaves no copy when the chat is not there to show it', async () => {
  await noteSentFiles('gone', {
    id: 'reply-3',
    files: [await written('harbor.html', 'Harbor map')]
  })
  expect(await readdir(storeRoot)).toEqual([])
})

it('keeps the files and the visible words of a very long reply cut for a phone', async () => {
  const text = 'Tide table. '.repeat(8000)
  await noteSentFiles(CHAT, { id: 'reply-4', text, files: [await written('tides.md', 'tides')] })
  const { item } = boundedFrameItem(measureHistoryItem((await rows())[0]!))
  const sent = sentOf(item)!
  expect(sent.files[0]!.name).toBe('tides.md')
  expect(sent.words!.endsWith('…')).toBe(true)
})

it('takes a slot’s file once, and only the file the slot was cut for', async () => {
  const { path, version } = await written('harbor.html', 'Harbor map')
  await stageSentFile('chat:1', path, { name: 'harbor.html', size: 10 })
  await stageSentFile('chat:2', path, { name: 'notes.md', size: 10 })
  expect(takeStagedFiles(['chat:1', 'chat:2'])).toEqual([
    { path, version },
    { path: 'notes.md', version: null }
  ])
  expect(takeStagedFiles(['chat:1'])).toEqual([])
})
