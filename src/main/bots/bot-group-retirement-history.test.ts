import { expect, it, vi } from 'vitest'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotGroupRuntime, runtimeBotGroups } from './bot-group-runtime'
import { retireMembers } from './bot-group-membership'
import { runRetirementAwareGroupOperation } from './bot-group-retiring'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { assertBotGroupSessionAgent } from './bot-group-session-access'

it('retries a failed stop and freezes rows produced while the old member stops', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000002'
  const rig = await createQueuedMessageTestRig({ sessionId })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  try {
    const operationId = await rig.workingSend()
    await rig.settleAccepted(operationId, 'opening')
    const identity = {
      provider: 'codex' as const,
      threadId: HOST_TEST_THREAD,
      turnId: `turn-of-${operationId}`,
      ordinal: 0
    }
    const turn = {
      kind: 'turn' as const,
      turnId: identity.turnId,
      userItemId: agentJournalSubmissionKey(operationId),
      startedAt: 1
    }
    const journal = rig.host.collaboratorsForTests().sessions.get(sessionId)!.journal
    await journal.appendItem(
      identity,
      { ...turn, state: 'running' },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this runtime supplies the ports exercised by retirement and handover.
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [{ id: 'bot', agent: 'codex', paused: false }] },
      notifyBotGroupsChanged: () => {},
      captureStructuredAgentSessionPresentation: () => null,
      chatTabPersonOf: () => 'no-one',
      chatTabPeople: () => [],
      closeChatTabs: async () => ({ hostList: false })
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    const group = {
      id: 'room',
      name: 'Room',
      hostId: 'local' as const,
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId, agent: 'codex' as const }],
      replyMode: { kind: 'all' as const }
    }
    groups.store.put(group)
    groups.store.append({
      id: 'post',
      groupId: 'room',
      author: { kind: 'owner' },
      text: 'Question',
      createdAt: 1,
      turns: [
        { operationId, botId: 'bot', botName: 'Bot', avatar: null, agent: 'codex', sessionId }
      ]
    })
    const close = rig.host.close.bind(rig.host)
    let firstClose = true
    let writeLastReply = true
    vi.spyOn(rig.host, 'close').mockImplementation(async (...args) => {
      if (firstClose) {
        firstClose = false
        throw new Error('temporary stop failure')
      }
      if (!writeLastReply) {
        return close(...args)
      }
      writeLastReply = false
      await journal.appendItem(
        { ...identity, ordinal: 1 },
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Last reply before close' }]
        },
        { fence: 1, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) } }
      )
      await journal.appendItem(
        identity,
        { ...turn, state: 'completed', outcome: 'success', completedAt: 2 },
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      return close(...args)
    })
    const retire = () =>
      runRetirementAwareGroupOperation(groups, group.id, () =>
        retireMembers(groups, { ...groups.store.get(group.id), members: [] })
      )
    await expect(retire()).rejects.toThrow('temporary stop failure')
    await retire()
    expect(groups.store.message('post')?.turns[0].frozenItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: expect.objectContaining({ kind: 'message', role: 'assistant' })
        })
      ])
    )
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})

it('does not freeze a partial journal after a real sink failure and eviction', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000006'
  const rig = await createQueuedMessageTestRig({ sessionId })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  let rejectWrite = (_error: Error) => {}
  const failingWrite = new Promise<never>((_resolve, reject) => {
    rejectWrite = reject
  })
  try {
    const operationId = await rig.workingSend()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these ports cover retirement and group persistence.
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] },
      notifyBotGroupsChanged: () => {},
      captureStructuredAgentSessionPresentation: () => null,
      chatTabPersonOf: () => 'no-one',
      chatTabPeople: () => [],
      closeChatTabs: async () => ({ hostList: false })
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    const group = {
      id: 'room',
      name: 'Room',
      hostId: 'local' as const,
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId, agent: 'codex' as const }],
      replyMode: { kind: 'all' as const }
    }
    groups.store.put(group)
    groups.store.append({
      id: 'post',
      groupId: 'room',
      author: { kind: 'owner' },
      text: 'Question',
      createdAt: 1,
      turns: [
        { operationId, botId: 'bot', botName: 'Bot', avatar: null, agent: 'codex', sessionId }
      ]
    })
    const journal = rig.host.collaboratorsForTests().sessions.get(sessionId)!.journal
    const append = vi.spyOn(journal, 'appendSteps').mockImplementation(() => failingWrite)
    const sink = rig.host.collaboratorsForTests().runtimeState.existingEventSink(sessionId)!
    rig
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'failed', ordinal: 0 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'lost row' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    rejectWrite(new Error('permanent journal write failure'))
    await vi.waitFor(() => expect(sink.state().failed).toBe(true))
    await vi.waitFor(() =>
      expect(
        rig.host.collaboratorsForTests().runtimeState.existingEventSink(sessionId)
      ).toBeUndefined()
    )
    append.mockRestore()
    rig.crashRestartHostProcess()
    setStructuredAgentSessionHost(rig.host)
    const restarted = new BotGroupRuntime(runtime)
    await expect(
      runRetirementAwareGroupOperation(restarted, 'room', () =>
        retireMembers(restarted, { ...restarted.store.get('room'), members: [] })
      )
    ).rejects.toThrow('history could not be verified')
    expect(restarted.store.message('post')?.turns[0].frozenItems).toBeUndefined()
    expect(restarted.store.get('room').members[0].retiring).toBe(true)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})

it('releases the group queue until a real pending acquire has exited', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000007'
  let release = () => {}
  let acquired = false
  let holdAcquire = false
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const rig = await createQueuedMessageTestRig({
    sessionId,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        if (holdAcquire) {
          acquired = true
          await gate
        }
        return adapter.acquire(input)
      }
    })
  })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  let send: ReturnType<typeof rig.send> | undefined
  let retiring: Promise<unknown> | undefined
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the ports used for group retirement.
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] },
      notifyBotGroupsChanged: () => {},
      captureStructuredAgentSessionPresentation: () => null,
      chatTabPersonOf: () => 'no-one',
      chatTabPeople: () => [],
      closeChatTabs: async () => ({ hostList: false })
    } as unknown as OrcaRuntimeService
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId, agent: 'codex' }],
      replyMode: { kind: 'all' }
    })
    await rig.host.close(sessionId, 'evict')
    holdAcquire = true
    send = rig.send('Start', undefined, {
      fence: rig.store.getConversation(sessionId)!.currentFence
    })
    await vi.waitFor(() => expect(acquired).toBe(true))
    retiring = runRetirementAwareGroupOperation(groups, 'room', () =>
      retireMembers(groups, { ...groups.store.get('room'), members: [] })
    )
    await vi.waitFor(() => expect(groups.store.get('room').members[0].retiring).toBe(true))
    await expect(
      runKeyedSerializedOperation(groups.queues, 'room', async () => 'progress')
    ).resolves.toBe('progress')
    expect(() => assertBotGroupSessionAgent(runtime, sessionId)).toThrow()
    release()
    await retiring
    await send.result
    expect(groups.store.get('room').members).toEqual([])
  } finally {
    release()
    await Promise.allSettled([retiring, send?.result])
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})

it('keeps an unfinished write witness across a host crash', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000010'
  const rig = await createQueuedMessageTestRig({ sessionId })
  try {
    await rig.workingSend()
    rig.crashRestartHostProcess()
    await expect(rig.host.reads.captureStreamedEventWrites(sessionId)()).rejects.toThrow(
      'history could not be verified'
    )
  } finally {
    await rig.dispose()
  }
})

it('settles an attach failure when the write witness cannot be created', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000012'
  const rig = await createQueuedMessageTestRig({ sessionId, restartable: true })
  try {
    await rig.host.close(sessionId, 'evict')
    const witnessDirectory = join(rig.root, 'journal-write-failures')
    await rm(witnessDirectory, { recursive: true, force: true })
    await writeFile(witnessDirectory, '')
    const operationId = hostTestOperationId()
    const params = hostTestAttachParams(rig.store.getRecord(sessionId)!.lease.runtimeFence, {
      envelope: {
        sessionId,
        clientOperationId: operationId,
        expectedRuntimeFence: rig.store.getRecord(sessionId)!.lease.runtimeFence,
        payloadFingerprint: ''
      }
    })
    await expect(rig.host.attach({ callerKey: 'client-1' }, params)).rejects.toThrow()
    expect(rig.store.getOperationRow('client-1', operationId)?.outcome.status).toBe('failed')
    expect(rig.store.getRecord(sessionId)?.lease.claimStatus).not.toBe('live')
    expect(rig.host.collaboratorsForTests().sessions.get(sessionId)?.child).toBeFalsy()
  } finally {
    await rig.dispose()
  }
})

it('resumes a cleanly stopped member after restarting before verification', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000011'
  const rig = await createQueuedMessageTestRig({ sessionId })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  try {
    await rig.workingSend()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these ports cover retirement.
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] },
      notifyBotGroupsChanged: () => {},
      captureStructuredAgentSessionPresentation: () => null,
      chatTabPersonOf: () => 'no-one',
      chatTabPeople: () => [],
      closeChatTabs: async () => ({ hostList: false })
    } as unknown as OrcaRuntimeService
    const groups = new BotGroupRuntime(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [
        { botId: 'bot', sessionId, agent: 'codex', retiring: true, retirementFailureTracked: true }
      ],
      replyMode: { kind: 'all' }
    })
    await rig.host.close(sessionId, 'evict')
    rig.crashRestartHostProcess()
    setStructuredAgentSessionHost(rig.host)
    const restarted = new BotGroupRuntime(runtime)
    await runRetirementAwareGroupOperation(restarted, 'room', () =>
      retireMembers(restarted, { ...restarted.store.get('room'), members: [] })
    )
    expect(restarted.store.get('room').members).toEqual([])
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})
