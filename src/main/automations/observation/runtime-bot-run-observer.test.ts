import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { observeRuntimeAutomationChatRun } from '../launch/automation-chat-session-reuse'
import { automationRunOperationId } from '../launch/automation-run-operation'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import {
  reattachedBotTarget,
  resolveReattachedBotRunDeliveryTarget
} from './runtime-bot-run-observer'

const BOT = makeTestBot({ id: 'bot-1', name: 'Ada', chatSessionId: 'home-1' })

function testAutomation(fields: Partial<Automation>): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test automation carries only the fields read by bot run delivery.
  return fields as Automation
}

function testJournal(snapshot: Record<string, unknown>): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test snapshot carries only the journal fields read by send-turn attribution.
  return snapshot as unknown as AgentJournalSnapshot
}

describe('observeRuntimeAutomationChatRun mid-turn restart delivery', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
  })

  it('keeps the teammate home when the bot changes before restart', () => {
    const target = reattachedBotTarget(
      { botId: 'bot-2', runsIn: 'new', resultsTo: 'chat', home: 'teammate-1' },
      { deliveryBotId: BOT.id, resultsTo: 'chat' }
    )
    expect(target).toEqual({ botId: BOT.id, runsIn: 'new', resultsTo: 'chat', home: 'teammate-1' })
  })

  it('keeps a dispatched report passive after the automation is edited and the host restarts', () => {
    const run = { trigger: 'scheduled', reportChatId: 'reports-a' } as const
    const edited = {
      bot: { botId: BOT.id, runsIn: 'chat', resultsTo: 'chat', letBotReact: true }
    } as const
    expect(resolveReattachedBotRunDeliveryTarget(edited, run, BOT, 'run-chat')).toEqual({
      runsIn: 'new',
      resultsTo: 'chat',
      ownsConversation: true
    })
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
      createdAt: 1_700_000_000_000,
      deliveryBotId: BOT.id,
      resultsTo: { linearIssue: 'ENG-7' }
    }
    // Edited since the run started: its result still goes where it was to go then.
    const automation = testAutomation({
      id: 'auto-1',
      name: 'Daily report',
      prompt: 'Summarize today.',
      enabled: true,
      dtstart: 1_000,
      bot: { botId: 'bot-2', runsIn: 'new', resultsTo: 'chat', reportChatId: 'reports-b' }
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
      usageLimitContinue: {
        onDispositionChange: () => () => {},
        awaitLimitSwitch: async () => null,
        disposition: async () => 'ended'
      },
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
      parts: {
        bots: {
          getConnectorCloud: () => ({
            status: () => ({ connected: true, signedIn: true }),
            postAsBot: async (botId: string, body: unknown) => {
              posted.push({ botId, body })
              return { ok: true as const, value: {} }
            }
          }),
          getExternalConversationSeam: () => null,
          records: { list: () => [BOT] }
        },
        host: {
          openAgentSessionRecordStore: async () => ({
            getOperationRow: () => undefined,
            getConversation: () => ({ provider: 'claude', location: { workspaceId: 'ws-1' } }),
            listRecords: () => []
          }),
          requireStore: () => ({
            getRepos: () => [],
            getAllWorktreeMeta: () => ({}),
            getFolderWorkspaces: () => []
          })
        },
        orchestration: { getOrchestrationDb: () => null },
        chatHost: { ensureStructuredAgentSessionHost: async () => {} }
      }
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
})
