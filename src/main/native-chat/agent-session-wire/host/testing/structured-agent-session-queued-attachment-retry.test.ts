import { mkdir, writeFile } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentSessionAttachmentStore } from '../../../agent-session-attachments/agent-session-attachment-store'
import type { AttachmentEvidence } from '../../../agent-session-attachments/agent-session-attachment-evidence'
import { agentSessionAttachmentStoreRoot } from '../../../agent-session-attachments/agent-session-attachment-references'
import { setAgentSessionAttachmentStore } from '../../../agent-session-attachments/agent-session-attachment-store-registry'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  QUEUED_RIG_CALLER,
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { retryRequest } from './structured-agent-session-writer-retry.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  setAgentSessionAttachmentStore(null)
  await rig?.dispose()
  rig = undefined
})

async function setupUpload() {
  const current = (rig = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: { isBotHome: () => true },
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:bot',
      workspaceKind: 'folder',
      wslDistro: null
    }
  }))
  const root = agentSessionAttachmentStoreRoot(current.journal().stateDirectory)
  await mkdir(root, { recursive: true })
  const store = new AgentSessionAttachmentStore(root, { hasSession: (id) => id === SESSION })
  setAgentSessionAttachmentStore(store)
  const callerKey = 'client-1'
  const bytes = Buffer.from('fixture-A')
  const { uploadId } = await store.startUpload({
    callerKey,
    sessionId: SESSION,
    name: 'task file.txt',
    byteLength: bytes.length
  })
  await store.appendChunk({
    callerKey,
    uploadId,
    offset: 0,
    contentBase64: bytes.toString('base64')
  })
  const { path } = await store.commitUpload({ callerKey, uploadId })
  return { current, path, store }
}

async function rejectedUpload() {
  const { current, path, store } = await setupUpload()
  await current.host.serialize(SESSION, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  )
  const { id } = current.send(`Read "${path}"`)
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get(id)).toMatchObject({
      state: 'returned',
      returnedRejection: { kind: 'conversationOpenElsewhere' }
    })
  )
  return { current, id, path, store }
}

it('keeps independent private evidence for identical queued messages without publishing it', async () => {
  const { current, path } = await setupUpload()
  await current.workingSend()
  const proofs: AttachmentEvidence[] = []
  for (let i = 0; i < 2; i++) {
    const { id, result } = current.send(`Read "${path}"`, 'queue-if-active')
    expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
    const read = await current.journal().reads.queue({
      kind: 'attachment-check',
      facts: current.journal().queuedMessages.facts(),
      query: { mode: 'edit', messageId: id }
    })
    if (read.kind !== 'attachment-check' || !read.check?.expected.evidence) {
      throw new Error('Missing attachment baseline')
    }
    proofs.push(read.check.expected.evidence)
    expect(read.check.card).not.toHaveProperty('attachmentEvidence')
  }
  expect(proofs[0]!.salt).not.toEqual(proofs[1]!.salt)
  const history = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(history).toMatchObject({
    ok: true,
    page: { queuedMessages: [{ state: 'waiting' }, { state: 'waiting' }] }
  })
  for (const proof of proofs) {
    expect(JSON.stringify(history)).not.toContain(proof.salt)
    expect(JSON.stringify(history)).not.toContain(proof.files[0]!.digest)
  }
})

it('refuses equal-length replacement, leaves the same card and accepts no submission', async () => {
  const { current, id, path } = await rejectedUpload()
  await writeFile(path, 'fixture-B')
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  expect(await current.submission(op)).toBeUndefined()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
})

it('rejects a replacement after consumption but before the restarted child takes the input', async () => {
  const { current, id, path } = await rejectedUpload()
  const release = current.holdNextStart()
  const op = hostTestOperationId()
  try {
    expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
    expect((await current.submission(op))?.handedOverAt).toBeUndefined()
    await writeFile(path, 'fixture-B')
  } finally {
    release()
  }
  await eventually(async () =>
    expect(await current.submission(op)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'attachmentInvalid', neverReachedAgent: true }
    })
  )
  expect((await current.submission(op))?.handedOverAt).toBeUndefined()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
  expect(await current.sendNow(id)).toMatchObject({ ok: false })
})

it('keeps the original evidence through text edits, and only binds a newly selected upload', async () => {
  const { current, id, path, store } = await rejectedUpload()
  const edit = async (file: string) => {
    const row = await current.journal().queuedMessages.get(id)
    if (!row) {
      throw new Error('Missing writer card')
    }
    const fields = {
      messageId: id,
      expectedBodyFingerprint: row.fingerprint,
      text: `Review "${file}"`
    }
    return current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: current.envelope(fields, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  }
  await writeFile(path, 'fixture-B')
  expect(await edit(path)).toMatchObject({ ok: true, value: { status: 'updated' } })
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id))
  ).toMatchObject({ ok: false })
  const callerKey = QUEUED_RIG_CALLER.callerKey
  const bytes = Buffer.from('fixture-C')
  const { uploadId } = await store.startUpload({
    callerKey,
    sessionId: SESSION,
    name: 'task file.txt',
    byteLength: bytes.length
  })
  await store.appendBytes({ callerKey, uploadId }, 0, bytes)
  const replacement = await store.commitUpload({ callerKey, uploadId })
  expect(await edit(replacement.path)).toMatchObject({ ok: true, value: { status: 'updated' } })
  const op = hostTestOperationId()
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id, op))
  ).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
  await current.settleAccepted(op, 'edited')
})

it('replays a committed retry without reading the attachment again', async () => {
  const { current, id, path } = await rejectedUpload()
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
  await current.settleAccepted(op, 'attachment')
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(page.ok).toBe(true)
  expect(JSON.stringify(page)).not.toContain('attachmentEvidence')
  await writeFile(path, 'fixture-B')
  expect(await current.sendNow(id, op)).toMatchObject({
    ok: true,
    replayed: true,
    value: { clientMessageId: op }
  })
  expect(await current.drafts()).toEqual([])
})
