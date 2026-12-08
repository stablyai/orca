import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestMessage,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredMailboxPointerHost } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { botMailOwner, runtimeBotGroups } from './bot-group-runtime'
import { retireMembers } from './bot-group-membership'
import { runRetirementAwareGroupOperation } from './bot-group-retiring'

it('refuses idle mail in native admission when the group bot changed providers', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000001'
  const rig = await createQueuedMessageTestRig({ sessionId, agent: 'claude' })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test supplies the runtime ports used for group mail admission.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { list: () => [{ id: 'bot', agent: 'codex', paused: false }] },
      notifyBotGroupsChanged: () => {}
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
      members: [{ botId: 'bot', sessionId, agent: 'claude' }],
      replyMode: { kind: 'all' }
    })
    const operationId = hostTestOperationId()
    const pointer = createStructuredMailboxPointerHost(botMailOwner(runtime))
    await expect(
      pointer.send({
        sessionId,
        dispatchId: null,
        operationId,
        expectedRuntimeFence: 1,
        body: hostTestMessage('worker report'),
        stillOwed: () => true
      })
    ).rejects.toThrow('does not match the bot agent')
    expect(await (await rig.host.journalReads(sessionId)).operationSent(operationId)).toBe(false)
    expect(groups.store.messages('room')).toEqual([])
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})

it('keeps idle mail out of the old session while retirement is paused', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000004'
  const rig = await createQueuedMessageTestRig({ sessionId, agent: 'claude' })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  let release = () => {}
  let entered = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const closing = new Promise<void>((resolve) => {
    entered = resolve
  })
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these ports cover retirement, group admission, and close handover.
    const runtime = {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db,
      ensureStructuredAgentSessionHost: async () => {},
      bots: { list: () => [{ id: 'bot', name: 'Bot', agent: 'claude', paused: false }] },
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
      members: [{ botId: 'bot', sessionId, agent: 'claude' as const }],
      replyMode: { kind: 'all' as const }
    }
    groups.store.put(group)
    const close = rig.host.close.bind(rig.host)
    vi.spyOn(rig.host, 'close').mockImplementation(async (...args) => {
      entered()
      await gate
      return close(...args)
    })
    const retiring = runRetirementAwareGroupOperation(groups, group.id, () =>
      retireMembers(groups, { ...group, members: [] })
    )
    try {
      await closing
      expect(groups.store.get('room').members[0].retiring).toBe(true)
      const operationId = hostTestOperationId()
      const pointer = createStructuredMailboxPointerHost(botMailOwner(runtime))
      await expect(
        pointer.send({
          sessionId,
          dispatchId: null,
          operationId,
          expectedRuntimeFence: 1,
          body: hostTestMessage('worker report'),
          stillOwed: () => true
        })
      ).rejects.toThrow('does not match the bot agent')
      expect(await (await rig.host.journalReads(sessionId)).operationSent(operationId)).toBe(false)
    } finally {
      release()
      await retiring
    }
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})

it('refuses journal admission when retirement begins after the mail beforeRun check', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000005'
  const rig = await createQueuedMessageTestRig({ sessionId, agent: 'claude' })
  const db = new OrchestrationDb(':memory:')
  setStructuredAgentSessionHost(rig.host)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test supplies the group mail ports.
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { list: () => [{ id: 'bot', agent: 'claude', paused: false }] },
      notifyBotGroupsChanged: () => {}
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
      members: [{ botId: 'bot', sessionId, agent: 'claude' }],
      replyMode: { kind: 'all' }
    })
    const owner = botMailOwner(runtime)
    vi.spyOn(groups, 'reserveMailTurn').mockImplementation(() => {})
    let passedBeforeRun = false
    const beforeSend = owner.beforeSend.bind(owner)
    owner.beforeSend = (input) => {
      beforeSend(input)
      passedBeforeRun = true
      const group = groups.store.get('room')
      groups.store.put({
        ...group,
        members: group.members.map((member) => ({ ...member, retiring: true }))
      })
    }
    const operationId = hostTestOperationId()
    const pointer = createStructuredMailboxPointerHost(owner)
    await expect(
      pointer.send({
        sessionId,
        dispatchId: null,
        operationId,
        expectedRuntimeFence: 1,
        body: hostTestMessage('worker report'),
        stillOwed: () => true
      })
    ).rejects.toThrow('does not match the bot agent')
    expect(passedBeforeRun).toBe(true)
    expect(await (await rig.host.journalReads(sessionId)).operationSent(operationId)).toBe(false)
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})
