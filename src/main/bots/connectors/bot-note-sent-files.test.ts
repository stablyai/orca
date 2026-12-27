import { mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { agentSessionAttachmentStoreRoot } from '../../native-chat/agent-session-attachments/agent-session-attachment-references'
import { setAgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { HOST_TEST_SESSION as CHAT } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { botSentFilesOf } from '#shared/bots/connectors/bot-sent-files'
import Database from '../../sqlite/sync-database'
import { noteSentFiles } from './bot-note-sent-files'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setAgentSessionAttachmentStore(null)
  await rig?.dispose()
  rig = undefined
})

// Unclaimed, the copies are swept after a week while the chat still shows their cards.
it('keeps the files an assistant sent once, as the chat’s own copies, across a restart', async () => {
  rig = await createQueuedMessageTestRig()
  await rig.workingSend()
  const storeRoot = agentSessionAttachmentStoreRoot(rig.root)
  setAgentSessionAttachmentStore(
    new AgentSessionAttachmentStore(storeRoot, { hasSession: () => true })
  )
  const work = join(rig.root, 'work')
  await mkdir(work)
  await writeFile(join(work, '0.html'), '<p>Harbor map</p>')
  await writeFile(join(work, 'tides.mov'), '')
  await truncate(join(work, 'tides.mov'), 50 * 1024 * 1024 + 1)
  const sent = {
    replyId: 'reply-1',
    text: 'Both versions.',
    files: [
      { path: join(work, '0.html'), name: 'harbor.html' },
      { path: join(work, 'tides.mov'), name: 'tides.mov' }
    ]
  }

  expect(await noteSentFiles(rig.host, CHAT, sent)).toBe(true)
  await noteSentFiles(rig.host, CHAT, sent)
  await rm(work, { recursive: true })
  await rig.crashRestartHostFromDisk()

  const history = await rig.host.history({ sessionId: CHAT, direction: 'tail' })
  const rows = (history.ok ? history.page.items : []).flatMap(({ body }) =>
    body.kind === 'status' && botSentFilesOf(body) ? [body] : []
  )
  expect(rows).toHaveLength(1)
  expect(rows[0]!).toMatchObject({ text: 'Both versions.\n\nSent harbor.html, tides.mov' })
  expect(botSentFilesOf(rows[0]!)!.words).toBe('Both versions.')
  const [kept, tooBig] = botSentFilesOf(rows[0]!)!.files
  expect(tooBig).toEqual({ name: 'tides.mov' })
  expect(await readFile(kept!.path!, 'utf8')).toBe('<p>Harbor map</p>')
  const db = new Database(join(rig.root, 'agent-session-domain.db'), { readonly: true })
  const claims = db.prepare('SELECT upload_id, session_id FROM agent_session_attachment_claims')
  expect(claims.all()).toEqual([{ upload_id: kept!.path!.split(/[\\/]/).at(-2), session_id: CHAT }])
  db.close()

  const again = { replyId: 'reply-2', files: [{ path: kept!.path!, name: 'harbor.html' }] }
  await noteSentFiles(rig.host, CHAT, again)
  const later = await rig.host.history({ sessionId: CHAT, direction: 'tail' })
  const last = later.ok ? later.page.items.at(-1)!.body : null
  const resent = last?.kind === 'status' ? botSentFilesOf(last)!.files[0]!.path! : ''
  expect(resent).not.toBe(kept!.path)
  expect(await readFile(resent, 'utf8')).toBe('<p>Harbor map</p>')
})
