import { expect, it, vi } from 'vitest'
import * as queueRows from '../../../agent-session-journal/journal-domain-queue-rows'
import * as sends from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { captureHostStructuredAgentSessionWork } from '../../observations/structured-agent-session-read-work'
import { admitJournalQueueBatch } from '../../../agent-session-journal/journal-domain-queue-batch'
import { JournalSqlDatabase } from '../../../agent-session-journal/database/journal-sql-database'
import * as relays from '../../../../provider-relay/app-provider-relays'
import { QUEUE_BATCH_BLOCK_COPY } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { readCodexMessageSteeringInputs } from '../../../../codex/structured/turns/codex-structured-message-options'
import type { CodexSession } from '../../../../codex/structured/session-lifecycle/codex-structured-session-state'
import { structuredMessageSteeringOptionsDiffer } from '../../../../../shared/agent-session/options/codex-message-compiler'
import { combinedQueueBody } from '../../../agent-session-journal/journal-domain-queue-batch-body'
import { MAX_PROMPT_BYTES } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  readQueuePublication,
  structuredQueueSendGate
} from '../../delivery/structured-agent-session-queued-publication'
import {
  HOST_TEST_NOW,
  hostTestAttachParams,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { projectQueuedImageCardPublication } from '../../../../runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-queued-image-capability'

// PR #55265. Moving a lease deadline must not republish unchanged queue bodies.
it.each([51, 510])(
  'reuses image previews and publishes zero replacements on renewal with %i queued cards',
  async (count) => {
    let now = HOST_TEST_NOW
    const rig = await createQueuedMessageTestRig({ now: () => now })
    try {
      await rig.workingSend()
      const { sessions } = rig.host.collaboratorsForTests()
      const journal = sessions.get(SESSION)!.journal
      for (let index = 0; index < count; index++) {
        await journal.queuedMessages.insert({
          messageId: hostTestOperationId(),
          body: {
            ...hostTestMessage('Check the attached example.'),
            blocks: [{ type: 'image-ref', path: '/fixture/sample.png' }]
          }
        })
      }
      const row = (await journal.queuedMessages.list())[0]!
      const owner = { callerKey: 'device', editId: 'edit-1' }
      const gate = structuredQueueSendGate({ store: rig.store, sessions }, SESSION, () => now)
      const legacy = { clientKind: 'mobile' as const, clientCapabilities: [] }
      const before = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      await journal.queuedMessages.editLeases.acquire(owner, {
        messageId: row.messageId,
        fingerprint: row.fingerprint
      })
      const original = await readQueuePublication(journal, gate)
      expect(original?.queuedMessages).toHaveLength(count)
      const editing = projectQueuedImageCardPublication(original!, legacy)
      expect(editing.queuedMessages[0]?.batchBlock).toBe('editing')
      expect(
        editing.queuedMessages.filter(
          (card, index) => card.body !== before.queuedMessages[index]?.body
        )
      ).toHaveLength(0)
      const revision = journal.queuedMessages.revision()
      let replacements = 0
      for (let renewal = 0; renewal < 3; renewal++) {
        now += 100
        await journal.queuedMessages.editLeases.renew(owner, row.messageId)
        if ((await readQueuePublication(journal, gate)) !== original) {
          replacements++
        }
      }
      expect(journal.queuedMessages.revision()).not.toBe(revision)
      expect(replacements).toBe(0)
      await journal.queuedMessages.editLeases.release(owner, row.messageId)
      const released = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      expect(released.queuedMessages).toBe(before.queuedMessages)
      await journal.queuedMessages.update({
        messageId: row.messageId,
        expectedBodyFingerprint: row.fingerprint,
        text: 'edited'
      })
      const edited = projectQueuedImageCardPublication(
        (await readQueuePublication(journal, gate))!,
        legacy
      )
      expect(edited.queuedMessages[0]?.body).not.toBe(before.queuedMessages[0]?.body)
    } finally {
      await rig.dispose()
    }
  }
)

it.each([2, 51])(
  'dispatches %i live sources in one submission and adds no writes, submissions, interrupts or dispatches on warm replay',
  async (count) => {
    const rig = await createQueuedMessageTestRig()
    try {
      await openBatchTurn(rig)
      const journal = rig.journal()
      const messageIds = Array.from({ length: count }, () => hostTestOperationId())
      for (const messageId of messageIds) {
        await journal.queuedMessages.insert({
          messageId,
          body: hostTestMessage(messageId),
          deliveryMode: 'queue',
          unattended: false
        })
      }
      const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
      if (!page.ok) {
        throw new Error('history refused')
      }
      const id = hostTestOperationId()
      const request = batchRequest(
        rig,
        {
          liveTurnId: 'running-turn',
          revision: page.page.queuedMessages![0]!.batchRevision!,
          messageIds
        },
        id
      )
      const writes = vi.spyOn(journal, 'write')
      rig.dispatch.mockClear()
      rig.cancelTurn.mockClear()
      rig.interruptTurn.mockClear()
      const counts = async () => {
        const events = await withTestAgentSessionDatabase(rig.root, (db) =>
          db
            .prepare(`
        SELECT json_array_length(e.changes_json,'$.cards') AS sources
        FROM journal_events e JOIN journal_submission_attempts a
        ON a.session_id=e.session_id AND a.epoch=e.epoch AND a.attempt_sequence=e.sequence
        WHERE a.message_id=?`)
            .all(id)
        )
        return [
          writes.mock.calls.filter(([op]) => op.kind === 'queue-batch').length,
          events.length,
          rig.dispatch.mock.calls.length,
          rig.cancelTurn.mock.calls.length + rig.interruptTurn.mock.calls.length,
          events.reduce((sum, row) => sum + Number(row.sources), 0)
        ]
      }
      expect(await request()).toMatchObject({ ok: true, replayed: false })
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
      await rig.settleAccepted(id, 'batch')
      const first = await counts()
      expect(first).toEqual([1, 1, 1, 0, count])
      expect(await request()).toMatchObject({ ok: true, replayed: true })
      expect((await counts()).map((n, i) => n - first[i]!)).toEqual([0, 0, 0, 0, 0])
    } finally {
      await rig.dispose()
    }
  }
)

it.each([51, 510])(
  'skips decoding and hashing %i cards for stale or unavailable turns',
  async (count) => {
    const rig = await createQueuedMessageTestRig()
    try {
      await openBatchTurn(rig)
      const journal = rig.journal()
      const messageIds = Array.from({ length: count }, () => hostTestOperationId())
      for (const messageId of messageIds) {
        await journal.queuedMessages.insert({
          messageId,
          body: hostTestMessage(messageId),
          deliveryMode: 'queue',
          unattended: false
        })
      }
      const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
      if (!page.ok) {
        throw new Error('history refused')
      }
      const batch = {
        revision: page.page.queuedMessages![0]!.batchRevision!,
        messageIds,
        liveTurnId: 'running-turn'
      }
      const { sessions } = rig.host.collaboratorsForTests()
      const authority = captureHostStructuredAgentSessionWork(
        { store: rig.store, sessions },
        SESSION,
        journal
      )
      const target = {
        sessionId: SESSION,
        epoch: journal.cursor().epoch,
        ownerToken: authority.handle
      }
      await withTestAgentSessionDatabase(rig.root, (db) => {
        const decoded = vi.spyOn(queueRows, 'readJournalDomainQueueRow')
        const hashed = vi.spyOn(sends, 'agentSessionSendBodyFingerprint')
        const admit = (request: typeof batch, ready = true) =>
          admitJournalQueueBatch(
            db,
            target,
            {
              kind: 'queue-batch',
              batch: request,
              clientMessageId: hostTestOperationId(),
              fence: 1
            },
            {
              identity: journal.identity,
              send: {
                ...authority,
                live: {
                  child: {
                    ready,
                    closing: false,
                    stopping: false,
                    acquisitionGeneration: 'generation-1',
                    fence: 1
                  },
                  steering: { kind: 'other' }
                }
              }
            },
            HOST_TEST_NOW
          )
        expect(() => admit({ ...batch, liveTurnId: 'stale' })).toThrow()
        expect(() => admit(batch, false)).toThrow()
        expect([decoded.mock.calls.length, hashed.mock.calls.length]).toEqual([0, 0])
        expect(() => admit({ ...batch, revision: 'stale' })).toThrow()
        expect(() => admit({ ...batch, messageIds: messageIds.toReversed() })).toThrow()
        expect(admit(batch).rows).toHaveLength(count)
        expect([decoded.mock.calls.length, hashed.mock.calls.length]).toEqual([
          3 * count,
          3 * count + 1
        ])
      })
    } finally {
      vi.restoreAllMocks()
      await rig.dispose()
    }
  }
)

it.each([10, 100])(
  'refuses live requests across %i cold chats without journal opens or relay probes',
  async (count) => {
    const rig = await createQueuedMessageTestRig()
    try {
      const ids = Array.from({ length: count }, () => hostTestOperationId())
      for (const sessionId of ids) {
        const envelope = {
          ...rig.envelope({}, 'agentSession.attach', hostTestOperationId(), sessionId),
          expectedRuntimeFence: null
        }
        expect(
          await rig.host.attach(
            QUEUED_RIG_CALLER,
            hostTestAttachParams(null, {
              envelope,
              providerHandle: { kind: 'codex', threadId: sessionId }
            })
          )
        ).toMatchObject({ ok: true })
      }
      await rig.restartHostProcess()
      const opens = vi.spyOn(JournalSqlDatabase.prototype, 'openSession')
      vi.spyOn(relays, 'providerRelayMayKeepChat').mockReturnValue(true)
      const probes = vi.spyOn(relays, 'providerRelayRunLiveness').mockResolvedValue('unknown')
      const batch = { revision: 'old', messageIds: ['a', 'b'], liveTurnId: 'old' }
      const results: Awaited<ReturnType<typeof rig.host.queuedMessagesSendAll>>[] = []
      for (const sessionId of ids) {
        const envelope = rig.envelope(
          { batch },
          'agentSession.queuedMessagesSendAll',
          hostTestOperationId(),
          sessionId
        )
        results.push(await rig.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, { batch, envelope }))
      }
      expect([opens.mock.calls.length, probes.mock.calls.length]).toEqual([0, 0])
      for (const result of results) {
        expect(result).toMatchObject({
          ok: false,
          refusal: { message: QUEUE_BATCH_BLOCK_COPY.unavailable }
        })
      }
    } finally {
      vi.restoreAllMocks()
      await rig.dispose()
    }
  }
)

it.each([10, 100])('visits and transfers zero of %i catalog models for live steering', (count) => {
  let visits = 0
  const models = Array.from({ length: count }, (_, index) => ({
    get id() {
      visits++
      return String(index)
    },
    name: String(index)
  }))
  const binding = { fence: 1, acquisitionGeneration: 'g' }
  const session = {
    ...binding,
    connection: { closed: false },
    options: new Map([['model', 'current']]),
    appliedTurnInputOptions: { model: 'current' },
    appliedTurnOptions: { model: 'current' },
    catalogAccess: { read: () => ({ models }) }
  }
  const captured = structuredClone(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: capture reads only the binding, connection, catalog and choices.
    readCodexMessageSteeringInputs(session as unknown as CodexSession, binding)
  )
  expect(visits).toBe(0)
  expect(captured).not.toHaveProperty('compiler.models')
  expect(captured).not.toHaveProperty('compiler.listedServiceTiers')
  expect(structuredMessageSteeringOptionsDiffer(captured, { model: 'current' })).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(captured, { model: 'other' })).toBe(true)
})

it.each([2, 51, 510])('bounds JSON encoding before joining %i oversized cards', (count) => {
  let reads = 0
  const body = hostTestMessage('a'.repeat(count === 2 ? 150000 : Math.floor(980000 / count)))
  const cards = Array.from({ length: count }, () => ({
    get body() {
      reads++
      return body
    }
  }))
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    expect(() => combinedQueueBody(cards)).toThrow()
    expect(reads).toBeLessThanOrEqual(Math.ceil(count * 0.3) + 1)
    expect(
      stringify.mock.calls.some(
        ([value]) =>
          Array.isArray(value) && value.some((block) => block.text?.length > MAX_PROMPT_BYTES)
      )
    ).toBe(false)
  } finally {
    stringify.mockRestore()
  }
  const blocks = (n: number) =>
    combinedQueueBody([
      { body: hostTestMessage('🦊\n"\\') },
      { body: hostTestMessage('a'.repeat(n)) }
    ]).blocks
  const atLimit = 1 + MAX_PROMPT_BYTES - Buffer.byteLength(JSON.stringify(blocks(1)))
  expect(Buffer.byteLength(JSON.stringify(blocks(atLimit)))).toBe(MAX_PROMPT_BYTES)
  expect(() => blocks(atLimit + 1)).toThrow()
})
