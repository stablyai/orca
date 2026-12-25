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
import { combinedQueueBody } from '../../../agent-session-journal/queued-messages/journal-domain-queue-batch-body'
import { MAX_PROMPT_BYTES } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import {
  batchRequest,
  openBatchTurn,
  queueBatchCards
} from './structured-agent-session-queue-batch.test-fixture'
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

async function withRig(
  run: (rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>) => Promise<void>
) {
  const rig = await createQueuedMessageTestRig()
  try {
    await run(rig)
  } finally {
    vi.restoreAllMocks()
    await rig.dispose()
  }
}

const opIds = (count: number) => Array.from({ length: count }, () => hostTestOperationId())

it.each([2, 51])(
  'dispatches %i live sources in one submission and adds no writes, submissions, interrupts or dispatches on warm replay',
  (count) =>
    withRig(async (rig) => {
      await openBatchTurn(rig)
      const messageIds = opIds(count)
      const { revision } = await queueBatchCards(rig, messageIds)
      const id = hostTestOperationId()
      const request = batchRequest(rig, { liveTurnId: 'running-turn', revision, messageIds }, id)
      const writes = vi.spyOn(rig.journal(), 'write')
      ;[rig.dispatch, rig.cancelTurn, rig.interruptTurn].forEach((fn) => fn.mockClear())
      const sql =
        "SELECT json_array_length(e.changes_json,'$.cards') AS sources FROM journal_events e JOIN journal_submission_attempts a ON a.session_id=e.session_id AND a.epoch=e.epoch AND a.attempt_sequence=e.sequence WHERE a.message_id=?"
      const counts = async () => {
        const events = await withTestAgentSessionDatabase(rig.root, (db) => db.prepare(sql).all(id))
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
    })
)

const CHILD = { closing: false, stopping: false, acquisitionGeneration: 'generation-1', fence: 1 }
it.each([51, 510])('skips decoding and hashing %i cards for stale or unavailable turns', (count) =>
  withRig(async (rig) => {
    await openBatchTurn(rig)
    const journal = rig.journal()
    const messageIds = opIds(count)
    const { revision } = await queueBatchCards(rig, messageIds)
    const batch = { revision, messageIds, liveTurnId: 'running-turn' }
    const deps = { store: rig.store, sessions: rig.host.collaboratorsForTests().sessions }
    const authority = captureHostStructuredAgentSessionWork(deps, SESSION, journal)
    const target = {
      sessionId: SESSION,
      epoch: journal.cursor().epoch,
      ownerToken: authority.handle
    }
    await withTestAgentSessionDatabase(rig.root, (db) => {
      const decoded = vi.spyOn(queueRows, 'readJournalDomainQueueRow')
      const hashed = vi.spyOn(sends, 'agentSessionSendBodyFingerprint')
      const reads = () => [decoded.mock.calls.length, hashed.mock.calls.length]
      const admit = (request: typeof batch, ready = true) => {
        const op = {
          kind: 'queue-batch' as const,
          batch: request,
          clientMessageId: hostTestOperationId(),
          fence: 1
        }
        const live = { child: { ...CHILD, ready }, steering: { kind: 'other' as const } }
        return admitJournalQueueBatch(
          db,
          target,
          op,
          { identity: journal.identity, send: { ...authority, live } },
          HOST_TEST_NOW
        )
      }
      expect(() => admit({ ...batch, liveTurnId: 'stale' })).toThrow()
      expect(() => admit(batch, false)).toThrow()
      expect(reads()).toEqual([0, 0])
      expect(() => admit({ ...batch, revision: 'stale' })).toThrow()
      expect(() => admit({ ...batch, messageIds: messageIds.toReversed() })).toThrow()
      expect(admit(batch).rows).toHaveLength(count)
      expect(reads()).toEqual([3 * count, 3 * count + 1])
    })
  })
)

it.each([10, 100])(
  'refuses live requests across %i cold chats without journal opens or relay probes',
  (count) =>
    withRig(async (rig) => {
      const ids = opIds(count)
      for (const sessionId of ids) {
        const env = rig.envelope({}, 'agentSession.attach', hostTestOperationId(), sessionId)
        const params = hostTestAttachParams(null, {
          envelope: { ...env, expectedRuntimeFence: null },
          providerHandle: { kind: 'codex', threadId: sessionId }
        })
        expect(await rig.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
      }
      await rig.restartHostProcess()
      const opens = vi.spyOn(JournalSqlDatabase.prototype, 'openSession')
      vi.spyOn(relays, 'providerRelayMayKeepChat').mockReturnValue(true)
      const probes = vi.spyOn(relays, 'providerRelayRunLiveness').mockResolvedValue('unknown')
      const batch = { revision: 'old', messageIds: ['a', 'b'], liveTurnId: 'old' }
      const refusal = { ok: false, refusal: { message: QUEUE_BATCH_BLOCK_COPY.unavailable } }
      for (const sessionId of ids) {
        const env = rig.envelope(
          { batch },
          'agentSession.queuedMessagesSendAll',
          hostTestOperationId(),
          sessionId
        )
        expect(
          await rig.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, { batch, envelope: env })
        ).toMatchObject(refusal)
      }
      expect([opens.mock.calls.length, probes.mock.calls.length]).toEqual([0, 0])
    })
)

it.each([10, 100])('visits and transfers zero of %i catalog models for live steering', (count) => {
  let visits = 0
  const models = Array.from({ length: count }, (_, i) => ({
    get id() {
      return (visits++, String(i))
    },
    name: String(i)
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
      return (reads++, body)
    }
  }))
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    expect(() => combinedQueueBody(cards)).toThrow()
    expect(reads).toBeLessThanOrEqual(Math.ceil(count * 0.3) + 1)
    const oversized = ([v]: unknown[]) =>
      Array.isArray(v) && v.some((b) => b.text?.length > MAX_PROMPT_BYTES)
    expect(stringify.mock.calls.some(oversized)).toBe(false)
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
