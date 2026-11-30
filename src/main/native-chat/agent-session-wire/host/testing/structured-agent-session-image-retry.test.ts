import { expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { AgentImageFitRequest } from '../../../agent-images/agent-image-fit-protocol'
import { writeFile, readFile, utimes } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAgentSessionAttachmentStore } from '../../../agent-session-attachments/agent-session-attachment-store-registry'
import { sweepAgentSessionAttachments } from '../../../agent-session-attachments/agent-session-attachment-sweep'
import { PNG } from 'pngjs'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig,
  QUEUED_RIG_CALLER as CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { preparePiRpcPrompt, PiRpcPromptError } from '../../../../pi/rpc/prompts/rpc-prompt'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { openTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  installAgentSessionAttachments,
  stopAgentSessionAttachments
} from '../../../../runtime/agent-session/installation/structured-agent-session-attachment-wiring'
import { structuredAgentSessionAttachmentSweepFacts } from '../../../../runtime/agent-session/installation/structured-agent-session-attachment-sweep'
import { createStructuredAgentSessionLogger } from '../structured-agent-session-logger'
import { storedMessageBody } from '../../../agent-session-journal/durable-rows/journal-storage-schema'
import {
  strictStorage,
  storageVerdict
} from '../../../agent-session-journal/durable-rows/journal-storage-strict'

const fitting = vi.hoisted(() => ({
  enabled: false,
  pasteFolder: '',
  beforeDecode: async (): Promise<void> => {}
}))
vi.mock('../../../paste-files/native-chat-paste-files', () => ({
  nativeChatPasteFolder: () => fitting.pasteFolder,
  isInsideNativeChatPasteFolder: () => false
}))
vi.mock('../../../../worker-threads/worker-thread-request-queue', () => ({
  WorkerThreadRequestQueue: class {
    canAccept() {
      return true
    }
    async retired() {}
    async dispatch(build: (id: number) => AgentImageFitRequest) {
      const request = build(1)
      await fitting.beforeDecode()
      const { fitAgentImageBytes } = await import('../../../agent-images/agent-image-fit')
      const bytes = fitting.enabled ? await fitAgentImageBytes(request.bytes) : null
      return { id: request.id, ok: true, bytes }
    }
  }
}))

async function openRigTurnFor(rig: QueuedMessageTestRig, id: string): Promise<void> {
  const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const turnId = `turn-of-${id}`
  await journal.appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: turnId },
    {
      kind: 'turn',
      turnId,
      startedAt: 1_700_000_000_000,
      userItemId: agentJournalSubmissionKey(id),
      state: 'running'
    },
    {
      fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

it('sends an old returned image card through fitting without editing its stored message', async () => {
  fitting.enabled = false
  const rig = await createQueuedMessageTestRig({ restartable: true, agent: 'claude' })
  fitting.pasteFolder = rig.root
  const database = await openTestAgentSessionDatabase(rig.root)
  const finishPreparation = Promise.withResolvers<void>()
  installAgentSessionAttachments({
    stateDirectory: rig.root,
    store: rig.store,
    journalDatabase: database,
    logger: createStructuredAgentSessionLogger()
  })
  try {
    const source = join(rig.root, 'retina.png')
    const original = Buffer.concat([
      PNG.sync.write(new PNG({ width: 2400, height: 1600 })),
      Buffer.alloc(6 * 1024 * 1024)
    ])
    await writeFile(source, original)
    const opener = await rig.workingSend()
    await rig.host.settleLateDispatch({
      sessionId: SESSION,
      clientMessageId: opener,
      providerIdentity: { provider: 'claude', sessionId: THREAD, uuid: 'opening' }
    })
    await openRigTurnFor(rig, opener)
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'text', text: 'Keep this screenshot and these words' },
        { type: 'image-ref', path: source }
      ]
    }
    const id = hostTestOperationId()
    const fields = { body, delivery: 'queue-if-active' as const }
    expect(
      await rig.host.send(CALLER, {
        ...fields,
        userSend: true,
        envelope: rig.envelope(fields, 'agentSession.send', id)
      })
    ).toMatchObject({ ok: true })
    await expect(preparePiRpcPrompt(body, false)).rejects.toBeInstanceOf(PiRpcPromptError)
    expect(await rig.sendNow(id)).toMatchObject({ ok: true })
    await eventually(async () => expect((await rig.handoff(id))?.handedOverAt).toBeDefined())
    const refused = await rig.handoff(id)
    await rig.settleRejected(
      refused!.clientMessageId,
      'An image on this message is larger than 5 MB'
    )
    await eventually(async () =>
      expect(await rig.drafts()).toContainEqual({ messageId: id, state: 'returned' })
    )
    const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    await expect(
      journal.prepareHandover({
        clientMessageId: refused!.clientMessageId,
        fence: 1,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        body
      })
    ).rejects.toThrow('no longer pending')
    fitting.enabled = true
    const startedPreparation = Promise.withResolvers<void>()
    fitting.beforeDecode = () => {
      startedPreparation.resolve()
      return finishPreparation.promise
    }
    const providerRead = Promise.withResolvers<string>()
    rig.dispatch.mockImplementation(async ({ body }) => {
      try {
        const image = body.blocks.find((block) => block.type === 'image-ref')
        if (!image?.path) {
          throw new Error('No image was sent to the provider')
        }
        const old = new Date(0)
        const facts = structuredAgentSessionAttachmentSweepFacts(database)
        await utimes(dirname(image.path), old, old)
        await sweepAgentSessionAttachments(getAgentSessionAttachmentStore()!, facts)
        await preparePiRpcPrompt(body, false)
        providerRead.resolve(image.path)
        return { state: 'admitted' }
      } catch (error) {
        providerRead.reject(error)
        throw error
      }
    })
    expect(await rig.sendNow(id)).toMatchObject({ ok: true })
    await startedPreparation.promise
    expect((await rig.handoff(id))?.handedOverAt).toBeUndefined()
    finishPreparation.resolve()
    const fittedPath = await providerRead.promise
    await eventually(async () => {
      const handoff = await rig.handoff(id)
      expect(handoff).toBeDefined()
      expect(rig.dispatch.mock.calls.at(-1)?.[0].body.blocks).toEqual([
        { type: 'text', text: 'Keep this screenshot and these words' },
        { type: 'image-ref', path: fittedPath }
      ])
    })
    expect((await journal.queuedMessages.get(id))?.body).toEqual(body)
    expect(fittedPath).not.toBe(source)
    expect(fittedPath).toMatch(/agent-session-attachments/)
    expect((await readFile(source)).equals(original)).toBe(true)
  } finally {
    finishPreparation.resolve()
    fitting.beforeDecode = async () => {}
    stopAgentSessionAttachments()
    await rig.dispose()
  }
})

it.each([false, true])(
  'keeps the old saved shape when the source changed=%s',
  async (sourceChanged) => {
    fitting.enabled = false
    const rig = await createQueuedMessageTestRig({ restartable: true, agent: 'claude' })
    fitting.pasteFolder = rig.root
    installAgentSessionAttachments({
      stateDirectory: rig.root,
      store: rig.store,
      journalDatabase: await openTestAgentSessionDatabase(rig.root),
      logger: createStructuredAgentSessionLogger()
    })
    try {
      const source = join(rig.root, 'original.png')
      const fixtureImage = (edge: number) => {
        const png = PNG.sync.write(new PNG({ width: edge, height: edge }))
        return Buffer.concat([png, Buffer.alloc(512 - png.length)])
      }
      const original = fixtureImage(2)
      const mtime = new Date('2026-01-01T00:00:00Z')
      await writeFile(source, original)
      await utimes(source, mtime, mtime)
      const store = getAgentSessionAttachmentStore()!
      const callerKey = CALLER.callerKey
      const { uploadId } = await store.startUpload({
        callerKey,
        sessionId: SESSION,
        name: 'view.png',
        byteLength: original.length,
        preparedFor: {
          path: source,
          sha256: createHash('sha256').update(original).digest('hex')
        }
      })
      await store.appendChunk({
        callerKey,
        uploadId,
        offset: 0,
        contentBase64: original.toString('base64')
      })
      const viewingCopy = await store.commitUpload({ callerKey, uploadId })

      const opener = await rig.workingSend()
      await rig.host.settleLateDispatch({
        sessionId: SESSION,
        clientMessageId: opener,
        providerIdentity: { provider: 'claude', sessionId: THREAD, uuid: 'opening' }
      })
      await openRigTurnFor(rig, opener)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'Keep the original screenshot' },
          { type: 'image-ref', path: source }
        ]
      }
      const id = hostTestOperationId()
      const fields = { body, delivery: 'queue-if-active' as const }
      expect(
        await rig.host.send(CALLER, {
          ...fields,
          userSend: true,
          envelope: rig.envelope(fields, 'agentSession.send', id)
        })
      ).toMatchObject({ ok: true })
      const journal = rig.host.collaboratorsForTests().sessions.get(SESSION)!.journal
      const saved = (await journal.queuedMessages.get(id))?.body
      expect(saved).toEqual({
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: 'Keep the original screenshot' },
          { type: 'image-ref', path: source }
        ]
      })
      expect(storageVerdict(strictStorage(storedMessageBody), saved)).toBe('stored')

      if (sourceChanged) {
        await writeFile(source, fixtureImage(3))
        await utimes(source, mtime, mtime)
      }
      expect(await rig.sendNow(id)).toMatchObject({ ok: true })
      await eventually(async () => {
        expect(rig.dispatch.mock.calls.at(-1)?.[0].body.blocks).toEqual([
          { type: 'text', text: 'Keep the original screenshot' },
          { type: 'image-ref', path: sourceChanged ? source : viewingCopy.path }
        ])
      })
    } finally {
      stopAgentSessionAttachments()
      await rig.dispose()
    }
  }
)
