import { link, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  let switched = false
  const current = (rig = await createQueuedMessageTestRig({
    restartable: true,
    hostDeps: {
      isBotHome: () => true,
      launchAccountHome: async (record) =>
        switched ? { variable: 'CODEX_HOME', path: '/fixture/other' } : record.accountHome
    },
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
  return {
    current,
    path,
    store,
    selectOtherAccount: (value: boolean) => {
      switched = value
    }
  }
}

async function rejectedUpload(suffix = '') {
  const setup = await setupUpload()
  const { current, path } = setup
  await current.host.serialize(SESSION, () =>
    current.host
      .collaboratorsForTests()
      .lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  vi.spyOn(current.adapter, 'open').mockRejectedValueOnce(
    new AgentSessionAcquisitionRefusal('busy', 'conversationOpenElsewhere')
  )
  const { id } = current.send(`Read "${path}${suffix}"`)
  await eventually(async () =>
    expect(await current.journal().queuedMessages.get(id)).toMatchObject({
      state: 'returned',
      returnedRejection: { kind: 'conversationOpenElsewhere' }
    })
  )
  return { ...setup, id, edit: (...files: string[]) => editCard(current, id, files) }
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

it.each([false, true])(
  'rechecks the original upload after a pre-dispatch refusal (edited: %s)',
  async (edited) => {
    const { current, id, path, edit } = await rejectedUpload()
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
    const changed = hostTestOperationId()
    expect(await current.sendNow(id, changed)).toMatchObject({ ok: false })
    expect(await current.submission(changed)).toBeUndefined()
    await writeFile(path, 'fixture-A')
    if (edited) {
      expect(await edit(path)).toMatchObject({ ok: true, value: { status: 'updated' } })
      const stale = hostTestOperationId()
      expect(await current.sendNow(id, stale)).toMatchObject({ ok: false })
      expect(await current.submission(stale)).toBeUndefined()
    }
    const next = hostTestOperationId()
    const request = edited ? await retryRequest(current, id, next) : null
    const send = () =>
      request
        ? current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)
        : current.sendNow(id, next)
    expect(await send()).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(next))?.handedOverAt).toBeDefined()
    )
    expect(await send()).toMatchObject({ ok: true, replayed: true })
    expect((await current.submission(op))?.handedOverAt).toBeUndefined()
    expect(
      (await current.journal().reads.input({ kind: 'linked-to', messageId: id })).submissions
    ).toHaveLength(2)
  }
)

async function editCard(current: QueuedMessageTestRig, id: string, files: string[]) {
  const row = await current.journal().queuedMessages.get(id)
  if (!row) {
    throw new Error('Missing writer card')
  }
  const fields = {
    messageId: id,
    expectedBodyFingerprint: row.fingerprint,
    text: `Review ${files.map((file) => `"${file}"`).join(' ')}`
  }
  return current.host.queuedMessageUpdate(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: current.envelope(fields, 'agentSession.queuedMessageUpdate', hostTestOperationId())
  })
}

async function uploadReplacement(store: AgentSessionAttachmentStore) {
  const callerKey = QUEUED_RIG_CALLER.callerKey
  const bytes = Buffer.from('fixture-C')
  const { uploadId } = await store.startUpload({
    callerKey,
    sessionId: SESSION,
    name: 'task file.txt',
    byteLength: bytes.length
  })
  await store.appendBytes({ callerKey, uploadId }, 0, bytes)
  return store.commitUpload({ callerKey, uploadId })
}

it('keeps the original evidence through text edits, and only binds a newly selected upload', async () => {
  const { current, id, path, store, edit } = await rejectedUpload()
  await writeFile(path, 'fixture-B')
  expect(await edit(path)).toMatchObject({ ok: true, value: { status: 'updated' } })
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id))
  ).toMatchObject({ ok: false })
  const replacement = await uploadReplacement(store)
  expect(await edit(replacement.path)).toMatchObject({ ok: true, value: { status: 'updated' } })
  const op = hostTestOperationId()
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id, op))
  ).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
  await current.settleAccepted(op, 'edited')
})

it('verifies a new upload replacing a malformed reference', async () => {
  const { current, id, store, edit } = await rejectedUpload('/extra')
  const file = await uploadReplacement(store)
  expect(await edit(file.path)).toMatchObject({ ok: true, value: { status: 'updated' } })
  const op = hostTestOperationId()
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id, op))
  ).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
})

it('cannot establish original evidence just by correcting a malformed suffix', async () => {
  const { current, id, path, edit } = await rejectedUpload('/extra')
  const original = await current.journal().queuedMessages.get(id)
  expect(await edit(path)).toMatchObject({ ok: false })
  expect(await current.journal().queuedMessages.get(id)).toEqual(original)
})

it('rejects an unverifiable addition without losing the original draft or proof', async () => {
  const { current, id, store, path, edit } = await rejectedUpload()
  const original = await current.journal().queuedMessages.get(id)
  const other = await uploadReplacement(store)
  await link(other.path, join(current.root, 'second-link'))
  expect(await edit(path, other.path)).toMatchObject({ ok: false })
  expect(await current.journal().queuedMessages.get(id)).toEqual(original)
  const op = hostTestOperationId()
  expect(await current.sendNow(id, op)).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
})

it('rejects a launch selection change during attachment verification before consuming the card', async () => {
  const { current, id, store, selectOtherAccount } = await rejectedUpload()
  const whenWritten = store.whenWritten.bind(store)
  vi.spyOn(store, 'whenWritten').mockImplementationOnce(async (file) => {
    await whenWritten(file)
    selectOtherAccount(true)
  })
  const request = await retryRequest(current, id)
  expect(await current.host.queuedMessageSend(QUEUED_RIG_CALLER, request)).toMatchObject({
    ok: false
  })
  expect(await current.submission(request.envelope.clientOperationId)).toBeUndefined()
  expect(await current.drafts()).toEqual([{ messageId: id, state: 'returned' }])
  selectOtherAccount(false)
  const op = hostTestOperationId()
  expect(
    await current.host.queuedMessageSend(QUEUED_RIG_CALLER, await retryRequest(current, id, op))
  ).toMatchObject({ ok: true })
  await eventually(async () => expect((await current.submission(op))?.handedOverAt).toBeDefined())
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
