// Guards #101570: noteLostGroupEnds keeps idle seats closed while settling crashed running turns.
import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  standInDispatch
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { noteLostGroupEnds } from './bot-group-lost-ends'
import { room, setup } from './bot-group-recovery.test-fixture'

const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const

function attachClaudeParams(sessionId: string) {
  return hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    provider: 'claude',
    agent: 'claude',
    providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
    accountHome: CLAUDE_HOME
  })
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('settles crashed running turns via cold open while keeping idle seats closed', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  const idleSeat = 'bot-group-member-idle'
  const crashedSeat = 'bot-group-member-crashed'
  const rig = await createQueuedMessageTestRig({
    sessionId: idleSeat,
    agent: 'claude',
    restartable: true,
    wrapAdapter: (scripted) => ({
      ...scripted,
      steeringMode: () => 'inject',
      dispatch: standInDispatch(async ({ sessionId, clientMessageId }) => ({
        state: 'accepted' as const,
        providerIdentity: {
          provider: 'claude' as const,
          sessionId,
          uuid: `msg-${clientMessageId}`
        }
      }))
    })
  })
  try {
    const attached = await rig.host.attach(QUEUED_RIG_CALLER, attachClaudeParams(crashedSeat))
    expect(attached).toMatchObject({ ok: true })

    // Seed an idle seat with a settled send and release it so it stays closed after restart.
    const idleSend = rig.send('Idle check', undefined, { sessionId: idleSeat })
    expect(await idleSend.result).toMatchObject({ ok: true })
    await rig.host.waitForSendSettlement(idleSeat, idleSend.id, { until: 'dispatched' })
    await eventually(() => expect(rig.host.mayHaveRunningTurn(idleSeat)).toBe(false))
    await rig.host.releaseIdleSession(idleSeat, true)

    // Seed a crashed seat whose turn row stayed running when the previous host process died.
    const crashedSend = rig.send('Status check', undefined, { sessionId: crashedSeat })
    expect(await crashedSend.result).toMatchObject({ ok: true })
    await rig.host.waitForSendSettlement(crashedSeat, crashedSend.id, { until: 'dispatched' })
    const sent = await rig.submission(crashedSend.id, crashedSeat)
    const userItemId = sent?.providerItemId ?? agentJournalSubmissionKey(crashedSend.id)
    const fence = rig.store.requireWritableRecord(crashedSeat).lease.runtimeFence
    await rig.journal(crashedSeat).appendItem(
      { provider: 'orca', clientMessageId: 'turn-crashed' },
      {
        kind: 'turn',
        turnId: 'turn-crashed',
        state: 'running',
        startedAt: HOST_TEST_NOW,
        userItemId
      },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    await rig.crashRestartHostFromDisk()
    expect(rig.host.hasSession(idleSeat)).toBe(false)
    expect(rig.host.hasSession(crashedSeat)).toBe(false)
    setStructuredAgentSessionHost(rig.host)

    const { groups, store } = setup({
      parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
    })
    const members = [
      { botId: 'scout', sessionId: idleSeat },
      { botId: 'guide', sessionId: crashedSeat }
    ]
    const group = { ...room('release'), members }
    store.put(group)
    const post = store.append(
      {
        id: 'post-1',
        groupId: group.id,
        author: { kind: 'owner' },
        text: 'Status check',
        createdAt: 1,
        turns: [
          {
            botId: 'guide',
            sessionId: crashedSeat,
            botName: 'Guide',
            agent: 'claude',
            avatar: null,
            operationId: crashedSend.id
          }
        ]
      },
      new Map([[crashedSend.id, 'context']])
    )
    store.update({ ...post, turns: [{ ...post.turns[0]!, placed: true as const }] })

    const openSpy = vi.spyOn(rig.host.deps.journalDatabase, 'openSession')
    await noteLostGroupEnds(
      groups,
      () => true,
      async () => {}
    )

    expect(rig.host.hasSession(idleSeat)).toBe(false)
    expect(rig.host.hasSession(crashedSeat)).toBe(true)
    expect(openSpy.mock.calls.map(([identity]) => identity.sessionId)).toEqual([crashedSeat])
    expect(groups.store.pendingReplyIntents(0)).toMatchObject([
      { groupId: group.id, sessionId: crashedSeat, turnId: 'turn-crashed' }
    ])
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
