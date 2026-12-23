import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { structuredAgentSessionSendTurn } from '../../../shared/structured-agent-session-send-turn'
import { makeTestBot } from '../../bots/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { observeRuntimeAutomationChatRun } from '../launch/automation-chat-session-reuse'
import { automationRunOperationId } from '../launch/automation-run-operation'
import {
  rebuildBotRunSend,
  resolveReattachedBotRunDeliveryTarget
} from './runtime-bot-run-observer'

const BOT = makeTestBot({ id: 'bot-1', name: 'Ada', chatSessionId: 'home-1' })

function testEvent(event: Record<string, unknown>): NonNullable<AutomationRun['event']> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test event carries only the fields read by route resolution.
  return event as unknown as NonNullable<AutomationRun['event']>
}

function testAutomation(fields: Partial<Automation>): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test automation carries only the fields read by bot run delivery.
  return fields as Automation
}

function testRun(fields: Partial<AutomationRun>): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test run carries only the fields read by bot run delivery.
  return fields as AutomationRun
}

function testJournal(snapshot: Record<string, unknown>): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test snapshot carries only the journal fields read by send-turn attribution.
  return snapshot as unknown as AgentJournalSnapshot
}

function makeHost(reads: {
  submission?: { payloadFingerprint: string }
  card?: { fingerprint: string } | null
  linked?: { payloadFingerprint: string }[]
}): Parameters<typeof rebuildBotRunSend>[0] {
  const host = {
    conversation: async () => ({
      journal: {
        reads: {
          submission: async () => reads.submission,
          input: async () => ({ submissions: reads.linked ?? [] })
        },
        queuedMessages: {
          get: async () => reads.card ?? null
        }
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rebuildBotRunSend reads only host.conversation().journal reads.
  return host as unknown as Parameters<typeof rebuildBotRunSend>[0]
}

describe('rebuildBotRunSend', () => {
  const live = new AbortController().signal

  it('rebuilds the fingerprint from a direct submission, a linked handoff, or a queued card', async () => {
    await expect(
      rebuildBotRunSend(
        makeHost({ submission: { payloadFingerprint: 'fp-direct' } }),
        's1',
        'm1',
        live
      )
    ).resolves.toEqual({ sessionId: 's1', clientMessageId: 'm1', fingerprint: 'fp-direct' })

    await expect(
      rebuildBotRunSend(
        makeHost({
          linked: [{ payloadFingerprint: 'fp-old' }, { payloadFingerprint: 'fp-handoff' }],
          card: { fingerprint: 'fp-card' }
        }),
        's1',
        'm1',
        live
      )
    ).resolves.toEqual({ sessionId: 's1', clientMessageId: 'm1', fingerprint: 'fp-handoff' })

    await expect(
      rebuildBotRunSend(makeHost({ card: { fingerprint: 'fp-card' } }), 's1', 'm1', live)
    ).resolves.toEqual({ sessionId: 's1', clientMessageId: 'm1', fingerprint: 'fp-card' })

    await expect(rebuildBotRunSend(makeHost({}), 's1', 'm1', live)).resolves.toBeNull()
  })
})

describe('resolveReattachedBotRunDeliveryTarget', () => {
  const slackConv = { source: 'slack' as const, externalId: 'C1:1.0' }
  const ownerConv = { source: 'slack' as const, externalId: 'C1:0.0' }

  it('rebuilds threadPost, resultsTo and conversation ownership for event and non-event runs', () => {
    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C1' } } },
        { trigger: 'scheduled' },
        BOT,
        's-new'
      )
    ).toEqual({ runsIn: 'new', resultsTo: { channel: 'C1' }, ownsConversation: true })

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'chat', resultsTo: 'thread' } },
        { trigger: 'event', event: testEvent({ source: 'slack', conversation: slackConv }) },
        BOT,
        'home-1'
      )
    ).toEqual({
      runsIn: 'chat',
      resultsTo: 'thread',
      threadPost: slackConv,
      ownsConversation: false
    })

    const rawLinkStore = {
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [
        {
          id: 'f1',
          externalConversations: [
            {
              ...ownerConv,
              sessionId: 's-owner',
              agent: 'claude',
              paneKey: '',
              bot: { kind: 'bot' as const, botId: BOT.id },
              createdAt: 1
            },
            {
              ...slackConv,
              sessionId: 's-adopted',
              agent: 'claude',
              paneKey: '',
              bot: { kind: 'bot' as const, botId: BOT.id },
              createdAt: 1
            }
          ]
        }
      ]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: findConversationChat scans only repos, worktree meta, and folder workspaces.
    const linkStore = rawLinkStore as unknown as Parameters<
      typeof resolveReattachedBotRunDeliveryTarget
    >[4]

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        {
          trigger: 'event',
          ownsRunChat: false,
          event: testEvent({
            source: 'slack',
            conversation: slackConv,
            threadOwner: { conversation: ownerConv }
          })
        },
        BOT,
        's-owner',
        linkStore
      )
    ).toEqual({
      runsIn: 'new',
      resultsTo: 'thread',
      threadPost: ownerConv,
      ownsConversation: false
    })

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        {
          trigger: 'event',
          event: testEvent({ source: 'linear', subject: 'ENG-42' })
        },
        BOT,
        's-linear'
      )
    ).toEqual({
      runsIn: 'new',
      resultsTo: { linearIssue: 'ENG-42' },
      ownsConversation: true
    })

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'chat', resultsTo: 'thread' } },
        {
          trigger: 'event',
          event: testEvent({ source: 'linear', subject: 'ENG-42' })
        },
        BOT,
        'home-1'
      )
    ).toEqual({
      runsIn: 'chat',
      resultsTo: { linearIssue: 'ENG-42' },
      ownsConversation: false
    })

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        { trigger: 'event', event: testEvent({ source: 'slack', conversation: slackConv }) },
        BOT,
        's-adopted',
        linkStore
      )
    ).toEqual({ runsIn: 'new', resultsTo: 'thread', ownsConversation: true })

    expect(
      resolveReattachedBotRunDeliveryTarget(
        { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        { trigger: 'event', event: testEvent({ source: 'slack', conversation: slackConv }) },
        BOT,
        's-unlinked',
        linkStore
      )
    ).toEqual({ runsIn: 'new', resultsTo: 'none', ownsConversation: true })
  })
})

describe('watchAndDeliverBotRun abort handling', () => {
  it('disposes the turn watch without delivering or releasing when aborted on host quit', async () => {
    const controller = new AbortController()
    const disposed = vi.fn()
    const deliver = vi.fn()
    const release = vi.fn()
    let rejectNext!: (error: Error) => void
    const turns = {
      next: () =>
        new Promise<never>((_resolve, reject) => {
          rejectNext = reject
        }),
      dispose: () => {
        disposed()
        rejectNext(new Error('stopped'))
      }
    }
    const automation = testAutomation({
      id: 'auto-1',
      name: 'Morning check',
      prompt: 'Check.',
      enabled: true,
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C1' } }
    })
    const run = testRun({
      id: 'run-1',
      trigger: 'scheduled',
      title: 'Morning check',
      scheduledFor: 100
    })

    const promise = watchAndDeliverBotRun({
      turns,
      send: { sessionId: 's1', clientMessageId: 'm1', fingerprint: 'fp' },
      results: { deliver },
      sessions: { release },
      automation,
      run,
      bot: BOT,
      runsIn: 'new',
      resultsTo: { channel: 'C1' },
      ownsConversation: true,
      signal: controller.signal
    })

    controller.abort()
    await expect(promise).rejects.toThrow('stopped')
    expect(disposed).toHaveBeenCalledTimes(1)
    expect(deliver).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
  })
})

describe('observeRuntimeAutomationChatRun mid-turn restart delivery', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
  })

  it('reattaches a dispatched bot run mid-turn, posts its result once, and releases its session', async () => {
    const run: AutomationRun = {
      id: 'run-restart-1',
      automationId: 'auto-1',
      title: 'Daily report',
      scheduledFor: 1_000,
      status: 'dispatched',
      trigger: 'scheduled',
      workspaceId: 'ws-1',
      sessionKind: 'chat',
      chatSessionId: 'chat-restart-1',
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: 1_000,
      dispatchedAt: 1_000,
      createdAt: 1_700_000_000_000
    }
    const automation = testAutomation({
      id: 'auto-1',
      name: 'Daily report',
      prompt: 'Summarize today.',
      enabled: true,
      dtstart: 1_000,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { linearIssue: 'ENG-7' } }
    })
    const messageId = automationRunOperationId(run, 'run-message')
    let turnState: 'running' | 'completed' = 'running'
    let emitCompletion: (() => void) | undefined
    const posted: { botId: string; body: unknown }[] = []
    const released: string[] = []

    const snapshot = (): AgentJournalSnapshot =>
      testJournal({
        sessionId: 'chat-restart-1',
        cursor: { epoch: 'e', sequence: 1 },
        submissions: [
          {
            clientMessageId: messageId,
            fence: 1,
            payloadFingerprint: 'fp-1',
            dispatchState: 'accepted',
            providerItemId: null,
            reason: null
          }
        ],
        items: [
          {
            itemId: 'turn-1',
            body: {
              kind: 'turn',
              turnId: 'turn-1',
              state: turnState,
              ...(turnState === 'completed' ? { outcome: 'success' } : {}),
              userItemId: agentJournalSubmissionKey(messageId)
            }
          },
          ...(turnState === 'completed'
            ? [
                {
                  itemId: 'reply-1',
                  turnScope: { kind: 'turn', turnItemId: 'turn-1' },
                  body: {
                    kind: 'message',
                    role: 'assistant',
                    blocks: [{ type: 'text', text: 'All systems nominal.' }]
                  }
                }
              ]
            : [])
        ]
      })

    const journal = {
      reads: {
        submission: async () => snapshot().submissions[0],
        input: async () => ({ submissions: [] }),
        queue: async () => ({ kind: 'get' as const, card: null }),
        operationWindow: async () => ({ snapshot: snapshot() })
      },
      queuedMessages: {
        get: async () => null,
        pauses: async () => []
      }
    }

    const host = {
      deps: {
        store: {
          getConversation: () => ({ currentFence: 1 }),
          isSessionInBackground: () => false,
          listRecords: () => []
        }
      },
      conversation: async () => ({ journal }),
      journalReads: async () => journal.reads,
      currentWork: async () => ({ actionablePrompts: () => [], scope: {} }),
      subscribe: async () => () => {},
      subscribeTurnCompletions: (listener: { emit: (event: unknown) => void }) => {
        emitCompletion = () =>
          listener.emit({ type: 'completion', completion: { sessionId: 'chat-restart-1' } })
        return () => {}
      },
      releaseIdleSession: async (sessionId: string) => {
        released.push(sessionId)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the host methods used by bot restart observation.
    setStructuredAgentSessionHost(host as never)

    const rawRuntime = {
      bots: { list: () => [BOT] },
      ensureStructuredAgentSessionHost: async () => {},
      openAgentSessionRecordStore: async () => ({
        getOperationRow: () => undefined,
        getConversation: () => ({ provider: 'claude', location: { workspaceId: 'ws-1' } }),
        listRecords: () => []
      }),
      getConnectorCloud: () => ({
        status: () => ({ connected: true, signedIn: true }),
        postAsBot: async (botId: string, body: unknown) => {
          posted.push({ botId, body })
          return { ok: true as const, value: {} }
        }
      }),
      getOrchestrationDb: () => null,
      getExternalConversationSeam: () => null,
      requireStore: () => ({
        getRepos: () => [],
        getAllWorktreeMeta: () => ({}),
        getFolderWorkspaces: () => []
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements only the runtime methods used by observeRuntimeAutomationChatRun.
    const runtime = rawRuntime as unknown as OrcaRuntimeService

    const pending = observeRuntimeAutomationChatRun(
      runtime,
      run,
      automation,
      new AbortController().signal
    )
    await vi.waitFor(() => expect(emitCompletion).toBeDefined())
    expect(posted).toEqual([])

    turnState = 'completed'
    emitCompletion!()

    const observation = await pending
    expect(observation.status).toBe('completed')
    expect(observation.outputSnapshot?.content).toBe('All systems nominal.')
    expect(posted).toEqual([
      {
        botId: BOT.id,
        body: {
          postId: 'run-restart-1',
          issue: 'ENG-7',
          text: 'All systems nominal.'
        }
      }
    ])
    expect(released).toEqual(['chat-restart-1'])
  })

  it('tracks a hostRestarted prompt across its kept card and linked recovery handoff', () => {
    const messageId = 'run-msg-1'
    const hostRestartedSubmission = {
      clientMessageId: messageId,
      fence: 1,
      payloadFingerprint: 'fp-1',
      dispatchState: 'rejected' as const,
      providerItemId: null,
      reason: 'Host restarted',
      rejection: { kind: 'hostRestarted' as const, summary: 'Host restarted' }
    }

    // Before recovery sends the kept card: returns 'unsent' so readRunTurn waits while the card is queued.
    expect(
      structuredAgentSessionSendTurn(
        testJournal({ submissions: [hostRestartedSubmission], items: [] }),
        { clientMessageId: messageId, fingerprint: 'fp-1' }
      )
    ).toEqual({ kind: 'unsent' })

    // After recovery hands off the kept card: tracks the linked handoff submission instead of the rejected original.
    const handoffId = 'handoff-1'
    const turn = {
      kind: 'turn' as const,
      turnId: 'turn-2',
      state: 'completed' as const,
      outcome: 'success' as const,
      userItemId: agentJournalSubmissionKey(handoffId)
    }
    expect(
      structuredAgentSessionSendTurn(
        testJournal({
          submissions: [
            hostRestartedSubmission,
            {
              clientMessageId: handoffId,
              queuedMessageId: messageId,
              fence: 2,
              payloadFingerprint: 'fp-1',
              dispatchState: 'accepted' as const,
              providerItemId: null,
              reason: null
            }
          ],
          items: [{ itemId: 'turn-2', body: turn }]
        }),
        { clientMessageId: messageId, fingerprint: 'fp-1' }
      )
    ).toEqual({
      kind: 'turn',
      itemId: 'turn-2',
      turn: {
        turnId: 'turn-2',
        state: 'completed',
        outcome: 'success',
        userItemId: agentJournalSubmissionKey(handoffId)
      }
    })
  })
})
