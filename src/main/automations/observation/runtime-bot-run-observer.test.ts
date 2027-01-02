import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { observeRuntimeAutomationChatRun } from '../launch/automation-chat-session-reuse'
import { automationOfRun } from '../ownership/automation-of-run'
import { automationRunOperationId } from '../launch/automation-run-operation'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './runtime-bot-run-observer'
import '../../runtime/orchestration/db/orchestration-db'
import { createRuntimeTerminalBlockedNotifier } from './automation-run-owner-notice'

const BOT = makeTestBot({ id: 'bot-1', name: 'Ada', chatSessionId: 'home-1' })
const OTHER_BOT = makeTestBot({ id: 'bot-2', name: 'Grace', chatSessionId: 'home-2' })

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

  it.each([
    { name: 'its bot', now: BOT.id, runsIn: 'new' },
    { name: 'its bot, though moved to a Chat of another since', now: OTHER_BOT.id, runsIn: 'chat' }
  ] as const)(
    'reattaches a dispatched bot run mid-turn, posts its result once as $name, and releases its session',
    async ({ now, runsIn }) => {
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
        bot: { botId: BOT.id, runsIn: 'new', resultsTo: { linearIssue: 'ENG-7' } },
        resultsTo: { linearIssue: 'ENG-7' }
      }
      // Edited since the run started: its result still goes where it was to go then.
      const edited = testAutomation({
        id: 'auto-1',
        name: 'Daily report',
        prompt: 'Summarize today.',
        enabled: true,
        dtstart: 1_000,
        bot: { botId: now, runsIn, resultsTo: { linearIssue: 'ENG-8' } }
      })
      const automation = automationOfRun([edited], run)
      const messageId = automationRunOperationId(run, 'run-message')
      let turnState: 'running' | 'completed' = 'running'
      let emitCompletion: (() => void) | undefined
      const posted: { botId: string; body: unknown }[] = []
      const released: string[] = []
      const bots = [BOT, OTHER_BOT]
      let settled = false
      let unreadableOnceSettled = false
      let cancelled: AbortController | undefined
      const words = (text: string) => ({
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }]
      })
      let said: object[] = [words('All systems nominal.')]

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
              ? said.map((body, index) => ({
                  itemId: `said-${index}`,
                  turnScope: { kind: 'turn', turnItemId: 'turn-1' },
                  body
                }))
              : [])
          ]
        })

      const journal = {
        reads: {
          submission: async () => {
            if (unreadableOnceSettled && settled) {
              cancelled?.abort()
              throw new Error('journal unavailable')
            }
            return snapshot().submissions[0]
          },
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
        observeConversationPublications: (
          _sessionId: string,
          listener: { next: (hint: unknown) => void }
        ) => {
          queueMicrotask(() => listener.next({ kind: 'snapshot', cursor: { epoch: 'e' } }))
          return () => {}
        },
        reads: {
          automationRun: async () => {
            settled = true
            return snapshot()
          },
          queuedSendAnswer: async () => null
        },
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
            records: { list: () => bots }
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

      // Its bot is gone when Orca starts again: nobody can post it, and no other bot does.
      bots.shift()
      const alone = await observeRuntimeAutomationChatRun(
        runtime,
        run,
        automation,
        new AbortController().signal
      )
      expect(alone).toMatchObject({ status: 'dispatch_failed', errorCode: 'botMissing' })
      expect(alone.outputSnapshot?.content).toBe('All systems nominal.')

      // Nothing to post: what it said before its tools is not its answer.
      said = [
        words('Checking the build first.'),
        { kind: 'tool-call', name: 'Bash', input: { command: 'make' }, state: 'completed' },
        words('NO_REPLY')
      ]
      const quiet = await observeRuntimeAutomationChatRun(
        runtime,
        run,
        automation,
        new AbortController().signal
      )
      expect(quiet.status).toBe('completed')
      expect(quiet.outputSnapshot?.content).toContain('Checking the build first.')

      // Its journal fails after its output was collected: the output stays.
      settled = false
      unreadableOnceSettled = true
      const unread = await observeRuntimeAutomationChatRun(
        runtime,
        run,
        automation,
        new AbortController().signal
      )
      expect(unread).toMatchObject({ status: 'dispatch_failed', errorCode: 'botMissing' })
      expect(unread.outputSnapshot?.content).toContain('Checking the build first.')
      // A cancel during that read still ends the observation.
      settled = false
      cancelled = new AbortController()
      await expect(
        observeRuntimeAutomationChatRun(runtime, run, automation, cancelled.signal)
      ).rejects.toThrow()
      expect(posted).toHaveLength(1)
    }
  )
})

it("tells the run's own bot that it is blocked, though the automation moved to another", async () => {
  const home = (id: string) => `00000000-0000-4000-8000-00000000000${id}`
  const told: string[] = []
  const notify = createRuntimeTerminalBlockedNotifier(
    {
      parts: {
        orchestration: {
          getOrchestrationDb: () =>
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a notice only looks for itself and is written
            ({
              inbox: { getMessageById: () => undefined },
              messages: {
                insertMessage: ({ to, type }: { to: string; type: string }) => {
                  told.push(to)
                  return { to_handle: to, type }
                }
              }
            }) as never
        },
        mail: { notifyMessageArrived: () => {} },
        bots: {
          records: {
            list: () => [
              { id: BOT.id, chatSessionId: home('1') },
              { id: OTHER_BOT.id, chatSessionId: home('2') }
            ]
          }
        }
      }
    },
    () => [
      testAutomation({
        id: 'auto-1',
        name: 'Daily report',
        bot: { botId: OTHER_BOT.id, runsIn: 'new', resultsTo: 'chat' }
      })
    ]
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a notice reads only these run fields
  const run = {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Daily report run 1',
    chatSessionId: null,
    bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'chat' }
  } as AutomationRun
  notify(run, 'permission', 'Waiting')
  await vi.waitFor(() => expect(told).toEqual([`orca_session_id:${home('1')}`]))
})
