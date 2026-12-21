import { afterEach, describe, expect, it, vi } from 'vitest'
import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD as THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeWithAutomationApiOperations } from '../runtime/workspaces/persisted-surfaces/automation-api-operations'
import {
  captureDeletedAutomationQueueTargets,
  withdrawDeletedAutomationQueuedCards,
  type DeletedAutomationQueueWithdrawalHost
} from './deleted-automation-queued-cards'
import { automationRunOperationId } from './launch/automation-run-operation'

function automationBody(automationId: string, runId: string, text: string) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    origin: 'automation-run' as const,
    automationRun: {
      runId,
      automation: {
        id: automationId,
        name: `Automation ${automationId}`,
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: '',
        workspaceId: null
      },
      trigger: 'scheduled' as const,
      instructionsLength: text.length
    },
    blocks: [{ type: 'text' as const, text }]
  }
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

describe('deleted automation queued cards', () => {
  it('withdraws only still-waiting cards for the deleted automation on an open busy session', async () => {
    const current = await createQueuedMessageTestRig({ restartable: true })
    rig = current
    const journal = current.journal()

    await journal.queuedMessages.insert({
      messageId: 'auto-1-dispatched',
      body: automationBody('auto-1', 'run-0', 'Already sent'),
      deliveryMode: 'queue',
      unattended: true
    })
    expect(await current.sendNow('auto-1-dispatched')).toMatchObject({ ok: true })
    const sentId = await current.handoffId('auto-1-dispatched')
    await eventually(() => {
      expect(current.dispatch.mock.calls.some(([call]) => call.clientMessageId === sentId)).toBe(
        true
      )
    })

    await journal.queuedMessages.insert({
      messageId: 'auto-1-wait-a',
      body: automationBody('auto-1', 'run-a', 'Stale run A'),
      deliveryMode: 'queue',
      unattended: true
    })
    await journal.queuedMessages.insert({
      messageId: 'auto-1-wait-b',
      body: automationBody('auto-1', 'run-b', 'Stale run B'),
      deliveryMode: 'queue',
      unattended: true
    })
    await journal.queuedMessages.insert({
      messageId: 'auto-2-wait',
      body: automationBody('auto-2', 'run-2', 'Other automation'),
      deliveryMode: 'queue',
      unattended: true
    })
    await journal.queuedMessages.insert({
      messageId: 'auto-1-returned',
      body: automationBody('auto-1', 'run-ret', 'Returned run'),
      deliveryMode: 'queue',
      unattended: true
    })
    await journal.queuedMessages.returnStopped(['auto-1-returned'])
    const userSend = await current.send('User follow-up', 'queue-if-active').result
    if (!userSend.ok || !('queued' in userSend.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(userSend)}`)
    }
    const userMessageId = userSend.value.queued.messageId

    const withdrawn = await current.host.withdrawQueuedAutomationRuns(HOST_TEST_SESSION, 'auto-1')
    expect(withdrawn).toEqual(['auto-1-wait-a', 'auto-1-wait-b'])
    expect((await journal.queuedMessages.get('auto-1-dispatched'))?.state).toBe('dispatched')
    expect((await journal.queuedMessages.get('auto-1-returned'))?.state).toBe('returned')
    expect((await journal.queuedMessages.get('auto-1-wait-a'))?.state).toBe('withdrawn')
    expect((await journal.queuedMessages.get('auto-1-wait-b'))?.state).toBe('withdrawn')
    expect((await journal.queuedMessages.get('auto-2-wait'))?.state).toBe('waiting')
    expect((await journal.queuedMessages.get(userMessageId))?.state).toBe('waiting')

    await current.settleAccepted(sentId, 'item-1')
    const threadId =
      activeProviderContext(current.store.getRecord(HOST_TEST_SESSION)!).head?.handle.nativeId ??
      THREAD
    current.providerEvents().appendLifecycleBatch!(
      'turn-1-completed',
      [
        {
          kind: 'item',
          identity: { provider: 'codex', threadId, turnId: 'turn-item-1', ordinal: 0 },
          body: {
            kind: 'turn',
            turnId: 'turn-item-1',
            userItemId: agentJournalSubmissionKey(sentId),
            state: 'completed',
            outcome: 'success',
            startedAt: NOW,
            completedAt: NOW
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )

    await eventually(async () => {
      expect((await journal.queuedMessages.get('auto-2-wait'))?.state).toBe('dispatched')
    })
    await current.settleAccepted(await current.handoffId('auto-2-wait'), 'item-2')
    current.providerEvents().appendLifecycleBatch!(
      'turn-2-completed',
      [
        {
          kind: 'item',
          identity: { provider: 'codex', threadId, turnId: 'turn-item-2', ordinal: 0 },
          body: {
            kind: 'turn',
            turnId: 'turn-item-2',
            userItemId: agentJournalSubmissionKey(await current.handoffId('auto-2-wait')),
            state: 'completed',
            outcome: 'success',
            startedAt: NOW,
            completedAt: NOW
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
    await eventually(async () => {
      expect((await journal.queuedMessages.get(userMessageId))?.state).toBe('dispatched')
    })

    expect(await current.handoff('auto-1-wait-a')).toBeUndefined()
    expect(await current.handoff('auto-1-wait-b')).toBeUndefined()
  })

  it('withdraws a waiting card from a resting session before drain can dispatch it', async () => {
    const current = await createQueuedMessageTestRig({ restartable: true })
    rig = current

    await current.journal().queuedMessages.insert({
      messageId: 'auto-rest-1',
      body: automationBody('auto-rest', 'run-rest-1', 'Do not run after delete'),
      deliveryMode: 'queue',
      unattended: true
    })

    await current.quitRestartHostProcess()
    expect(current.host.hasSession(HOST_TEST_SESSION)).toBe(false)
    const dispatchBefore = current.dispatch.mock.calls.length

    const withdrawn = await current.host.withdrawQueuedAutomationRuns(
      HOST_TEST_SESSION,
      'auto-rest'
    )
    expect(withdrawn).toEqual(['auto-rest-1'])
    await current.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect((await current.journal().queuedMessages.get('auto-rest-1'))?.state).toBe('withdrawn')
    expect(current.dispatch.mock.calls.length).toBe(dispatchBefore)
  })

  it('captures bot targets, follows /clear lineage, and tolerates failing sessions', async () => {
    expect(
      captureDeletedAutomationQueueTargets({
        automation: { bot: undefined },
        runs: [],
        bots: []
      })
    ).toBeNull()

    const ensureHost = vi.fn(async () => {})
    expect(
      await withdrawDeletedAutomationQueuedCards(
        'auto-none',
        { sessionIds: [], runMessageIds: new Set() },
        { getHost: () => null, ensureHost }
      )
    ).toEqual([])
    expect(ensureHost).toHaveBeenCalledTimes(1)

    const chatRun = {
      id: 'run-chat-failed',
      createdAt: 100,
      status: 'dispatch_failed' as const,
      sessionKind: 'chat' as const,
      chatSessionId: 'session-old-run'
    }
    const chatTargets = captureDeletedAutomationQueueTargets({
      automation: {
        bot: {
          botId: 'bot-1',
          runsIn: 'chat',
          resultsTo: 'chat',
          chat: { sessionId: 'session-chosen' }
        }
      },
      runs: [chatRun],
      bots: [
        {
          id: 'bot-1',
          chatSessionId: 'session-owner-home',
          shares: [
            {
              kind: 'account',
              shareId: 'share-1',
              accountId: 'teammate-1',
              name: 'Alex',
              email: 'alex@example.com',
              addedAt: 0,
              homeSessionId: 'session-teammate-home'
            }
          ]
        }
      ]
    })
    expect(chatTargets?.sessionIds).toEqual([
      'session-owner-home',
      'session-teammate-home',
      'session-chosen',
      'session-old-run'
    ])
    expect(chatTargets?.runMessageIds.has(automationRunOperationId(chatRun, 'run-message'))).toBe(
      true
    )

    const newModeTargets = captureDeletedAutomationQueueTargets({
      automation: { bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' } },
      runs: [
        chatRun,
        {
          id: 'run-new-active',
          createdAt: 200,
          status: 'dispatched' as const,
          sessionKind: 'chat' as const,
          chatSessionId: 'session-new-active'
        }
      ],
      bots: [{ id: 'bot-1', chatSessionId: 'session-owner-home', shares: [] }]
    })
    expect(newModeTargets?.sessionIds).toEqual(['session-owner-home', 'session-new-active'])

    const records = new Map([
      [
        'session-root',
        {
          sessionId: 'session-root',
          location: { executionHostId: 'local' },
          conversationCommand: {
            command: 'clear',
            phase: 'committed',
            replacementSessionId: 'session-cleared'
          }
        }
      ],
      [
        'session-cleared',
        {
          sessionId: 'session-cleared',
          location: { executionHostId: 'local' }
        }
      ],
      [
        'session-broken',
        {
          sessionId: 'session-broken',
          location: { executionHostId: 'local' }
        }
      ]
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const host = {
      deps: {
        store: {
          readOnly: false,
          getConversation: (id: string) => records.get(id) ?? null,
          listConversations: () => [...records.values()],
          getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
        }
      },
      withdrawQueuedAutomationRuns: vi.fn(async (sessionId: string) => {
        if (sessionId === 'session-broken') {
          throw new Error('corrupt journal')
        }
        return sessionId === 'session-cleared' ? ['cleared-card'] : []
      })
    }
    try {
      const withdrawn = await withdrawDeletedAutomationQueuedCards(
        'auto-1',
        {
          sessionIds: ['session-root', 'session-broken'],
          runMessageIds: new Set(['msg-1'])
        },
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test provides only the host store and withdrawal fields read by withdrawDeletedAutomationQueuedCards.
          getHost: () => host as unknown as DeletedAutomationQueueWithdrawalHost
        }
      )
      expect(withdrawn).toEqual(['cleared-card'])
      expect(host.withdrawQueuedAutomationRuns.mock.calls.map(([id]) => id)).toEqual([
        'session-root',
        'session-cleared',
        'session-broken'
      ])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('runtime deleteAutomation withdraws waiting cards only after deletion succeeds', async () => {
    const current = await createQueuedMessageTestRig({ restartable: true })
    rig = current
    setStructuredAgentSessionHost(current.host)
    expect(getStructuredAgentSessionHost()).toBe(current.host)

    const journal = current.journal()
    await current.workingSend()
    await journal.queuedMessages.insert({
      messageId: 'auto-rt-card',
      body: automationBody('auto-rt', 'run-rt-1', 'Runtime delete test'),
      deliveryMode: 'queue',
      unattended: true
    })

    const automationRecord = {
      id: 'auto-rt',
      bot: { botId: 'bot-rt', runsIn: 'chat' as const, resultsTo: 'chat' as const }
    }
    const deletedIds = new Set<string>()
    const runtime = {
      store: {
        listAutomations: () => (deletedIds.has('auto-rt') ? [] : [automationRecord]),
        listAutomationRuns: () => [],
        getBotsIncludingPending: () => [
          { id: 'bot-rt', chatSessionId: HOST_TEST_SESSION, shares: [] }
        ]
      },
      automation: {
        delete: vi.fn(async (id: string, expectedOwner?: { authority: string }) => {
          if (expectedOwner?.authority === 'wrong') {
            throw new Error('owner_mismatch')
          }
          deletedIds.add(id)
          return { removed: true, id }
        })
      },
      withAutomationProbePriority: <T>(run: () => T): T => run(),
      automationChangeSelector: () => null,
      publishAutomationDefinitionChange: () => {},
      ensureStructuredAgentSessionHost: vi.fn(async () => {})
    }

    await expect(
      OrcaRuntimeWithAutomationApiOperations.prototype.deleteAutomation.call(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes deleteAutomation with the subset of OrcaRuntimeWithAutomationApiOperations fields it accesses.
        runtime as unknown as OrcaRuntimeWithAutomationApiOperations,
        'auto-rt',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test supplies a minimal expectedOwner token checked by the local fake delete().
        { authority: 'wrong' } as unknown as Parameters<
          OrcaRuntimeWithAutomationApiOperations['deleteAutomation']
        >[1]
      )
    ).rejects.toThrow('owner_mismatch')
    expect((await journal.queuedMessages.get('auto-rt-card'))?.state).toBe('waiting')

    await expect(
      OrcaRuntimeWithAutomationApiOperations.prototype.deleteAutomation.call(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes deleteAutomation with the subset of OrcaRuntimeWithAutomationApiOperations fields it accesses.
        runtime as unknown as OrcaRuntimeWithAutomationApiOperations,
        'auto-rt'
      )
    ).resolves.toEqual({ removed: true, id: 'auto-rt' })
    expect((await journal.queuedMessages.get('auto-rt-card'))?.state).toBe('withdrawn')
  })
})
