// Guards #89286: journal-only rewind skips agent spawn/stop (even cold), preserves warm handle/
// receipts/divider/staged-selection/history_origin_json, and refuses stale prepared/succeeded cuts.
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { openJournalDomainDatabase } from '../../agent-session-journal/database/journal-domain-database'
import { journalDomainDatabasePath } from '../../agent-session-journal/database/journal-host-database'
import { agentSessionInstructionsContext } from '../../../runtime/agent-session/records/agent-session-instructions-receipt'
import { createTestParams } from '../host/testing/structured-agent-session-create.test-fixture'
import { buildProviderSwitchHandoff } from '../operations/structured-agent-session-provider-handoff'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { persistRewindRecord } from './structured-rewind-record'
import { recoverStructuredRewind } from './structured-rewind-recovery'
import { rewindInDoubt } from '../operations/structured-agent-session-send-preparation'

const createJournalOnlyRig = () =>
  createQueuedMessageTestRig({
    restartable: true,
    rewind: async () => {
      throw new Error('adapter.rewind must not run for journalOnly')
    },
    recoverRewind: async () => {
      throw new Error('adapter.recoverRewind must not run for journalOnly')
    }
  })

const originalDateNow = Date.now
const NOOP_LOGGER = { warn: () => {}, error: () => {} }
afterEach(() => {
  Date.now = originalDateNow
})

type TestSession = Awaited<
  ReturnType<Awaited<ReturnType<typeof createQueuedMessageTestRig>>['host']['conversation']>
>

const appendStopNote = async (
  session: TestSession,
  fence: number,
  clientMessageId: string,
  observedAt: number
): Promise<void> => {
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId },
    { kind: 'status', tone: 'neutral', text: 'Cancellation requested.' },
    { fence, turnScope: { kind: 'thread' }, observedAt }
  )
}

async function appendWithdrawnPrompt(session: TestSession, fence: number, text: string) {
  const messageId = hostTestOperationId()
  const itemId = agentJournalSubmissionKey(messageId)
  await session.journal.appendSubmission({
    clientMessageId: messageId,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
    payloadFingerprint: `fp-${messageId}`,
    origin: 'client',
    source: { kind: 'user' },
    fence
  })
  const rejection = agentSessionFailureWords(
    agentSessionFailureFact('cancelled', { neverReachedAgent: true }),
    { surface: 'rejection' }
  )
  await session.journal.resolveDispatch({
    clientMessageId: messageId,
    state: 'rejected',
    ...rejection,
    fence
  })
  return { messageId, itemId }
}

function rewindParams(
  sessionId: string,
  clientOperationId: string,
  fence: number,
  itemId: string,
  expectedEpoch: string
) {
  return {
    envelope: {
      sessionId,
      clientOperationId,
      expectedRuntimeFence: fence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.rewind',
        sessionId,
        fields: { itemId, expectedEpoch }
      })
    },
    itemId,
    expectedEpoch
  }
}

it('rewinds a brand-new cold session without any provider handle or spawning an agent', async () => {
  const COLD = 'session-cold'
  const rig = await createJournalOnlyRig()
  try {
    expect(
      await rig.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, COLD))
    ).toMatchObject({ ok: true })
    expect(rig.store.getRecord(COLD)!.providerHandleChain).toEqual([])
    const session = await rig.host.conversation(COLD)
    const epochBefore = session.journal.cursor().epoch
    const fence = rig.store.getConversation(COLD)!.currentFence
    const { itemId } = await appendWithdrawnPrompt(session, fence, 'cold stopped')
    await appendStopNote(session, fence, 'stop:cold-1', NOW + 20)
    const expectedTail = session.journal.cursor().sequence
    rig.starts.mockImplementation(() => {
      throw new Error('journalOnly rewind must not spawn a cold agent')
    })

    const result = await rig.host.mutations.rewind(
      QUEUED_RIG_CALLER,
      rewindParams(COLD, hostTestOperationId(), fence, itemId, epochBefore)
    )
    expect(result).toMatchObject({ ok: true })
    const record = rig.store.getRecord(COLD)!
    expect(record.rewind).toMatchObject({ journalOnly: true, phase: 'completed' })
    expect(record.rewind?.journalOnlyTailSequence).toBe(expectedTail)
    expect(record.rewind?.portable).toBeUndefined()
    expect(record.providerHandleChain).toEqual([])
    expect(session.journal.cursor().epoch).not.toBe(epochBefore)
    expect(await session.journal.reads.item(itemId)).toBeNull()
    expect(await session.journal.reads.item(agentJournalSubmissionKey('stop:cold-1'))).toBeNull()
  } finally {
    await rig.dispose()
  }
})

it('preserves warm handle, instructionsKey, divider, stagedTargetSelection, and history_origin_json on journalOnly rewind', async () => {
  const rig = await createJournalOnlyRig()
  try {
    await rig.host.close(SESSION, 'evict')
    const beforeSwitch = rig.store.getRecord(SESSION)!
    const switchBoundaryOperationId = 'sw-codex-1'
    await rig.store.updateRecord(SESSION, {
      kind: 'commit-provider-switch',
      commit: {
        provider: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
        handoff: buildProviderSwitchHandoff({
          record: beforeSwitch,
          previousHandoff: undefined,
          fromProvider: 'claude',
          targetProvider: 'codex',
          switchBoundaryOperationId,
          now: NOW
        }),
        divider: { fromAgent: 'claude', toAgent: 'codex' },
        switchBoundaryOperationId,
        now: NOW
      }
    })
    const switched = rig.store.getRecord(SESSION)!
    const handleFence = switched.lease.runtimeFence
    expect(
      await rig.host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(handleFence))
    ).toMatchObject({ ok: true })
    const liveFence = rig.store.getRecord(SESSION)!.lease.runtimeFence
    await rig.store.updateRecord(SESSION, {
      kind: 'instructions-key',
      receipt: {
        sessionId: SESSION,
        fence: liveFence,
        key: 'instr-v1',
        context: agentSessionInstructionsContext(rig.store.getRecord(SESSION)!)
      }
    })
    await rig.store.updateRecord(SESSION, {
      kind: 'staged-target-selection',
      targetSelection: { agent: 'claude' },
      now: NOW
    })

    const warmBefore = rig.store.getRecord(SESSION)!
    expect(warmBefore.providerHandleChain.length).toBeGreaterThan(0)
    expect(warmBefore.instructionsKey).toBe('instr-v1')
    expect(warmBefore.providerSwitchDivider).toEqual({ fromAgent: 'claude', toAgent: 'codex' })
    expect(warmBefore.stagedTargetSelection).toEqual({ agent: 'claude' })

    const originJson = JSON.stringify({
      providerHandle: { kind: 'codex', threadId: HOST_TEST_THREAD },
      raw: {
        version: 1,
        kind: 'legacy_import',
        providerHandle: { kind: 'codex', threadId: HOST_TEST_THREAD },
        importedAt: NOW
      }
    })
    const { db } = openJournalDomainDatabase(journalDomainDatabasePath(rig.root))
    try {
      db.prepare('UPDATE journal_chat_state SET history_origin_json=? WHERE session_id=?').run(
        originJson,
        SESSION
      )
    } finally {
      db.close()
    }

    const session = await rig.host.conversation(SESSION)
    const fence = rig.store.getConversation(SESSION)!.currentFence
    const { itemId } = await appendWithdrawnPrompt(session, fence, 'warm stopped')
    const epochBefore = session.journal.cursor().epoch

    const result = await rig.host.mutations.rewind(
      QUEUED_RIG_CALLER,
      rewindParams(SESSION, hostTestOperationId(), fence, itemId, epochBefore)
    )
    expect(result).toMatchObject({ ok: true })
    const after = rig.store.getRecord(SESSION)!
    expect(after.rewind?.phase).toBe('completed')
    expect(after.rewind?.journalOnly).toBe(true)
    expect(after.providerHandleChain).toEqual(warmBefore.providerHandleChain)
    expect(after.instructionsKey).toBe('instr-v1')
    expect(after.providerSwitchDivider).toEqual({ fromAgent: 'claude', toAgent: 'codex' })
    expect(after.stagedTargetSelection).toEqual({ agent: 'claude' })
    const { db: dbCheck } = openJournalDomainDatabase(journalDomainDatabasePath(rig.root))
    try {
      const row = dbCheck
        .prepare('SELECT history_origin_json FROM journal_chat_state WHERE session_id=?')
        .get(SESSION)
      expect(row?.history_origin_json).toBe(originJson)
    } finally {
      dbCheck.close()
    }
  } finally {
    await rig.dispose()
  }
})

it('recovers matching prepared journalOnly cuts without recoverRewind and refuses stale tail or provider-succeeded cuts', async () => {
  const rig = await createJournalOnlyRig()
  try {
    const session = await rig.host.conversation(SESSION)
    const fence = rig.store.getConversation(SESSION)!.currentFence
    const first = await appendWithdrawnPrompt(session, fence, 'first stopped')
    const tailAtConfirm = session.journal.cursor().sequence
    const epochBefore = session.journal.cursor().epoch
    const rewindOf = () => rig.store.getRecord(SESSION)!.rewind
    const seedRewind = (
      f: number,
      itemId: string,
      epoch: string,
      tail: number,
      phase: 'prepared' | 'provider-succeeded',
      extra: Partial<AgentSessionRewindRecord> = {}
    ) =>
      persistRewindRecord(rig.store, SESSION, f, {
        operationId: hostTestOperationId(),
        callerKey: QUEUED_RIG_CALLER.callerKey,
        itemId,
        providerItemId: itemId,
        expectedEpoch: epoch,
        journalOnly: true,
        journalOnlyTailSequence: tail,
        phase,
        ...extra
      })
    const recover = (f: number, logger = NOOP_LOGGER) =>
      recoverStructuredRewind(
        { store: rig.store, logger },
        SESSION,
        session.journal,
        f,
        rig.adapter
      )
    const expectSpyReject = async (spy: { mockRestore: () => void }, msg: string) => {
      try {
        await expect(recover(nextFence)).rejects.toThrow(msg)
      } finally {
        spy.mockRestore()
      }
    }

    // (a) Valid prepared journalOnly cut matching tail sequence completes cleanly.
    await seedRewind(fence, first.itemId, epochBefore, tailAtConfirm, 'prepared')
    await recover(fence)
    expect(rewindOf()?.phase).toBe('completed')
    expect(await session.journal.reads.item(first.itemId)).toBeNull()

    // (b) Injecting a second stopped prompt after confirm refuses prepared journalOnly without deleting either.
    const nextFence = rig.store.getConversation(SESSION)!.currentFence
    const target = await appendWithdrawnPrompt(session, nextFence, 'target stopped')
    const confirmTail = session.journal.cursor().sequence
    const confirmEpoch = session.journal.cursor().epoch
    const second = await appendWithdrawnPrompt(session, nextFence, 'arrived after confirm')
    const seedTarget = (
      phase: 'prepared' | 'provider-succeeded',
      extra: Partial<AgentSessionRewindRecord> = {},
      tail = confirmTail
    ) => seedRewind(nextFence, target.itemId, confirmEpoch, tail, phase, extra)
    const read = (id: string) => session.journal.reads.item(id)
    const expectKept = async () =>
      expect(await Promise.all([target.itemId, second.itemId].map(read))).not.toContain(null)
    await seedTarget('prepared')
    await recover(nextFence)
    expect(rewindOf()).toMatchObject({ phase: 'refused', reason: 'provider-refused' })
    await expectKept()

    // (c) Stale provider-succeeded record (no file side effects) refuses cleanly instead of throwing.
    await seedTarget('provider-succeeded')
    await recover(nextFence)
    expect(rewindOf()).toMatchObject({ phase: 'refused', reason: 'provider-refused' })

    const refused = { status: 'refused', reason: 'provider-refused' } as const
    const rewindTarget = (id: string, f = nextFence, epoch = confirmEpoch) =>
      rig.host.mutations.rewind(
        QUEUED_RIG_CALLER,
        rewindParams(SESSION, hostTestOperationId(), f, id, epoch)
      )
    // (c2) Clean restore failure (filesRestored=false, no partial/rollback flags) + stale tail settles refused.
    const cleanFail = { restoreFiles: true, filesRestored: false } as const
    await seedTarget('provider-succeeded', cleanFail)
    expect(await recover(nextFence)).toEqual(refused)
    expect(rewindOf()).toMatchObject({ phase: 'refused', reason: 'provider-refused', ...cleanFail })
    expect(rewindInDoubt(rig.store.getRecord(SESSION))).toBe(false)
    await expectKept()

    // (d) Unknown, restored, partial, or rollback-incomplete restore + stale tail stays in-doubt.
    const inDoubtCases: Partial<AgentSessionRewindRecord>[] = [
      { restoreFiles: true },
      { restoreFiles: true, filesRestored: true },
      { restoreFiles: true, filesRestored: false, filesRollbackIncomplete: true },
      {
        restoreFiles: true,
        filesRestored: false,
        filesPartlyRestored: { folder: '/repo', backupDir: '/tmp/bak' }
      }
    ]
    for (const extra of inDoubtCases) {
      await seedTarget('provider-succeeded', extra)
      await expect(recover(nextFence)).rejects.toThrow('agent_session_rewind:invalid-target')
      expect(rewindOf()).toMatchObject({ phase: 'provider-succeeded', ...extra })
      expect(rewindOf()?.filesRestored).toBe(extra.filesRestored)
      expect(rewindInDoubt(rig.store.getRecord(SESSION))).toBe(true)
      await expectKept()
    }

    // (e) Phase-save failure in settleUnranRewind propagates instead of reporting provider-refused.
    await seedTarget('provider-succeeded')
    const diskSpy = vi
      .spyOn(rig.store, 'updateRecord')
      .mockRejectedValueOnce(new Error('disk full'))
    await expectSpyReject(diskSpy, 'disk full')
    expect(rewindOf()?.phase).toBe('provider-succeeded')

    // (f) recordOperationOutcome failure after phase save warns cleanly and returns provider-refused.
    const warn = vi.fn()
    const outcomeSpy = vi
      .spyOn(rig.store, 'recordOperationOutcome')
      .mockRejectedValueOnce(new Error('ledger busy'))
    try {
      expect(await recover(nextFence, { warn, error: () => {} })).toEqual(refused)
    } finally {
      outcomeSpy.mockRestore()
    }
    expect(rewindOf()).toMatchObject({ phase: 'refused', reason: 'provider-refused' })
    const scope = { scope: 'rewind-unsupported-settlement' }
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining(scope))

    // (g) Failed completeRewind keeps filesRestored undefined; clean stale refusal leaves chat usable; matching tail commits atomically.
    const tailNow = session.journal.cursor().sequence
    await seedTarget('provider-succeeded', { restoreFiles: true }, tailNow)
    const origComplete = session.journal.completeRewind.bind(session.journal)
    const completeSpy = vi
      .spyOn(session.journal, 'completeRewind')
      .mockImplementationOnce(async (...args) => {
        await appendStopNote(session, nextFence, 'stop:race-before-commit', NOW + 40)
        return origComplete(...args)
      })
    await expectSpyReject(completeSpy, 'agent_session_rewind:stale-evidence')
    expect(rewindOf()).toMatchObject({ phase: 'provider-succeeded', restoreFiles: true })
    expect(rewindOf()?.filesRestored).toBeUndefined()
    await expect(recover(nextFence)).rejects.toThrow('agent_session_rewind:invalid-target')
    await seedTarget('provider-succeeded', cleanFail, tailNow)
    expect(await recover(nextFence)).toEqual(refused)
    expect(rewindInDoubt(rig.store.getRecord(SESSION))).toBe(false)
    expect(await rewindTarget(target.itemId)).toMatchObject({ ok: true })
    const thirdFence = rig.store.getConversation(SESSION)!.currentFence
    const thirdEpoch = session.journal.cursor().epoch
    const third = await appendWithdrawnPrompt(session, thirdFence, 'third stopped')
    await seedRewind(
      thirdFence,
      third.itemId,
      thirdEpoch,
      session.journal.cursor().sequence,
      'provider-succeeded',
      { restoreFiles: true }
    )
    expect(await recover(thirdFence)).toEqual({ status: 'completed' })
    expect(rewindOf()).toMatchObject({
      phase: 'completed',
      restoreFiles: true,
      filesRestored: false
    })
    expect(await session.journal.reads.item(third.itemId)).toBeNull()
  } finally {
    await rig.dispose()
  }
})

it('refuses immediate journalOnly rewind without overwriting failure when a prompt or stop note arrives before recovery', async () => {
  const rig = await createJournalOnlyRig()
  try {
    const session = await rig.host.conversation(SESSION)
    const runtime = rig.host.collaboratorsForTests().runtimeState
    const flush = runtime.flushEventSink.bind(runtime)
    let inject: (() => Promise<void>) | null = null
    let injectOp = ''
    vi.spyOn(runtime, 'flushEventSink').mockImplementation(async (sid, ...rest) => {
      const rw = rig.store.getRecord(SESSION)?.rewind
      if (inject && rw?.operationId === injectOp && rw.phase === 'provider-succeeded') {
        const fn = inject
        inject = null
        await fn()
      }
      return flush(sid, ...rest)
    })

    const fence = rig.store.getConversation(SESSION)!.currentFence
    const epochBefore = session.journal.cursor().epoch
    const a = await appendWithdrawnPrompt(session, fence, 'stopped a')
    let bId = ''
    const opA = hostTestOperationId()
    injectOp = opA
    inject = async () => {
      bId = (await appendWithdrawnPrompt(session, fence, 'late b')).itemId
    }
    const paramsA = rewindParams(SESSION, opA, fence, a.itemId, epochBefore)
    const refusedShape = {
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'rewindRefused', rewindReason: 'provider-refused' }
      }
    }
    const expectRefusedReplay = async (
      params: ReturnType<typeof rewindParams>,
      keptId: () => string
    ) => {
      const res = await rig.host.mutations.rewind(QUEUED_RIG_CALLER, params)
      expect(inject).toBeNull()
      expect(res).toMatchObject(refusedShape)
      expect(await rig.host.mutations.rewind(QUEUED_RIG_CALLER, params)).toMatchObject({
        ok: false,
        refusal: { code: 'agent_session_operation_invalid' }
      })
      expect(await session.journal.reads.item(a.itemId)).not.toBeNull()
      expect(await session.journal.reads.item(keptId())).not.toBeNull()
      expect(session.journal.cursor().epoch).toBe(epochBefore)
    }
    await expectRefusedReplay(paramsA, () => bId)
    expect(rig.store.getRecord(SESSION)!.rewind).toMatchObject({
      operationId: opA,
      phase: 'refused',
      reason: 'provider-refused'
    })

    const noteId = agentJournalSubmissionKey('stop:late-race')
    const opB = hostTestOperationId()
    injectOp = opB
    inject = () => appendStopNote(session, fence, 'stop:late-race', NOW + 30)
    await expectRefusedReplay(
      rewindParams(SESSION, opB, fence, a.itemId, epochBefore),
      () => noteId
    )

    // No-race control succeeds and removes A, B, and the stop note.
    const ok = await rig.host.mutations.rewind(
      QUEUED_RIG_CALLER,
      rewindParams(SESSION, hostTestOperationId(), fence, a.itemId, epochBefore)
    )
    expect(ok).toMatchObject({ ok: true })
    expect(rig.store.getRecord(SESSION)!.rewind?.phase).toBe('completed')
    expect(session.journal.cursor().epoch).not.toBe(epochBefore)
    expect(
      await Promise.all([a.itemId, bId, noteId].map((id) => session.journal.reads.item(id)))
    ).toEqual([null, null, null])
  } finally {
    await rig.dispose()
  }
})
