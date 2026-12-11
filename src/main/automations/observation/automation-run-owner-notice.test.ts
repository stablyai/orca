import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { automationRunOperationId } from '../launch/automation-run-operation'
import {
  AUTOMATION_RUN_OWNER_NOTICE_SENDER,
  AUTOMATION_RUN_QUIET_MS,
  automationRunBlockedNoticeId,
  automationRunPromptNoticeId,
  automationRunQuietNoticeId,
  notifyAutomationRunTerminalBlocked,
  resolveAutomationRunNoticeRecipient
} from './automation-run-owner-notice'
import { observeAutomationChatRun } from './runtime-chat-run-observer'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'

const NOW = Date.parse('2026-12-10T10:00:00Z')
const STARTER_SESSION = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
const RUN_CHAT_SESSION = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
const BOT_HOME_SESSION = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
const UNRELATED_SESSION = testOrcaSessionId('44444444-4444-4444-8444-444444444444')

const STARTER_ADDRESS = formatOrcaSessionAddress(STARTER_SESSION)
const BOT_HOME_ADDRESS = formatOrcaSessionAddress(BOT_HOME_SESSION)
const UNRELATED_ADDRESS = formatOrcaSessionAddress(UNRELATED_SESSION)

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-42',
    automationId: 'auto-1',
    title: 'Nightly check run 1',
    scheduledFor: NOW,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: RUN_CHAT_SESSION,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: NOW,
    dispatchedAt: NOW,
    createdAt: NOW,
    startedBy: { sessionId: STARTER_SESSION },
    ...overrides
  }
}

function runningSnapshot(
  messageId: string,
  turnItemId = 'turn-item-1',
  providerTurnId = 'provider-turn-1'
): AgentJournalSnapshot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the observer reads
  return {
    sessionId: RUN_CHAT_SESSION,
    cursor: { epoch: 'e1', sequence: 1 },
    submissions: [
      {
        clientMessageId: messageId,
        fence: 1,
        payloadFingerprint: '',
        dispatchState: 'accepted',
        providerItemId: null,
        reason: null
      }
    ],
    items: [
      {
        itemId: turnItemId,
        body: {
          kind: 'turn',
          turnId: providerTurnId,
          state: 'running',
          userItemId: agentJournalSubmissionKey(messageId)
        }
      }
    ]
  } as unknown as AgentJournalSnapshot
}

function approvalPrompt(
  itemId: string,
  title: string,
  turnItemId = 'turn-item-1'
): AgentJournalRenderItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: approval item fixture
  return {
    itemId,
    observedAt: NOW,
    turnScope: { kind: 'turn', turnItemId },
    body: {
      kind: 'approval',
      title,
      toolName: 'Bash',
      resolution: { state: 'pending' }
    }
  } as unknown as AgentJournalRenderItem
}

type ObserverHarness = {
  db: OrchestrationDb
  notified: { handle: string; type: string }[]
  prompts: AgentJournalRenderItem[]
  stalePromptIds: Set<string>
  working: boolean
  statusSummary?: Pick<AgentSessionStatusSummary, 'backgroundTasks' | 'children'>
  emit: (hint: unknown) => void
  currentWorkCalls: number
  attach: (run?: AutomationRun, automation?: Partial<Automation>) => AbortController
}

function createHarness(): ObserverHarness {
  const db = new OrchestrationDb(':memory:')
  const notified: { handle: string; type: string }[] = []
  let observerNext: ((hint: unknown) => void) | null = null
  const harness: ObserverHarness = {
    db,
    notified,
    prompts: [],
    stalePromptIds: new Set(),
    working: true,
    statusSummary: undefined,
    currentWorkCalls: 0,
    emit: (hint) => observerNext?.(hint),
    attach: (run = makeRun(), automation?: Partial<Automation>) => {
      const messageId = automationRunOperationId(run, 'run-message')
      const snapshot = runningSnapshot(messageId)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal chat host for observer
      setStructuredAgentSessionHost({
        automationRun: async () => snapshot,
        queuedSendAnswer: async () => null,
        currentWork: async () => {
          harness.currentWorkCalls += 1
          return {
            working: () => harness.working,
            hasActionablePrompt: () => harness.prompts.length > 0,
            actionablePrompts: () => harness.prompts,
            activeTurnId: () => 'provider-turn-1',
            turnScope: () => ({ kind: 'turn', turnItemId: 'turn-item-1' }),
            scope: { isCurrentItem: (id: string) => !harness.stalePromptIds.has(id) }
          }
        },
        readStatusSummary: () => harness.statusSummary,
        subscribeTurnCompletions: () => () => {},
        observeConversationPublications: (
          _sessionId: string,
          observer: { next: (hint: unknown) => void }
        ) => {
          observerNext = observer.next
          queueMicrotask(() => observer.next({ kind: 'snapshot', journal: null, source: 'local' }))
          return () => {
            if (observerNext === observer.next) {
              observerNext = null
            }
          }
        }
      } as never)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime for observer
      const runtime = {
        ensureStructuredAgentSessionHost: async () => {},
        openAgentSessionRecordStore: async () => ({
          getOperationRow: () => undefined,
          getConversation: () => ({ provider: 'opencode', location: { workspaceId: 'ws-1' } })
        }),
        getOrchestrationDb: () => db,
        notifyMessageArrived: (handle: string, type: string) => {
          notified.push({ handle, type })
        },
        bots: {
          list: () => [{ id: 'bot-1', chatSessionId: BOT_HOME_SESSION }]
        }
      } as unknown as OrcaRuntimeService
      const controller = new AbortController()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the fields the observer reads
      const fullAutomation = {
        id: run.automationId,
        name: 'Nightly check',
        ...automation
      } as Automation
      void observeAutomationChatRun(runtime, run, controller.signal, true, {
        automation: fullAutomation
      }).catch(() => {})
      return controller
    }
  }
  return harness
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
  setStructuredAgentSessionHost(null)
})

describe('automation run owner notices', () => {
  it('mails the starter once on a pending prompt, skips repeats after restart, and mails once after 10 quiet minutes', async () => {
    const harness = createHarness()
    try {
      const prompt = approvalPrompt('prompt-1', 'Run rm -rf build')
      harness.prompts = [prompt]

      const firstAttach = harness.attach()
      await flushMicrotasks()

      const promptId = automationRunPromptNoticeId('run-42', 'prompt-1')
      const sent = harness.db.getMessageById(promptId)
      expect(sent).toBeDefined()
      expect(sent?.from_handle).toBe(AUTOMATION_RUN_OWNER_NOTICE_SENDER)
      expect(sent?.to_handle).toBe(STARTER_ADDRESS)
      expect(sent?.type).toBe('escalation')
      expect(sent?.priority).toBe('high')
      expect(sent?.subject).toContain('Nightly check')
      expect(sent?.body).toContain('run-42')
      expect(sent?.body).toContain(RUN_CHAT_SESSION)
      expect(sent?.body).toContain('Run rm -rf build')
      expect(sent?.body).toContain('orca automations runs --id auto-1')
      expect(sent?.body).toContain('orca automations cancel-run --id auto-1 --run run-42')
      expect(harness.notified).toEqual([{ handle: STARTER_ADDRESS, type: 'escalation' }])
      expect(harness.db.getUnreadDirectMessageTypes(UNRELATED_ADDRESS)).toEqual([])

      // Quiet timer must stay off while a prompt is pending.
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS + 60_000)
      expect(
        harness.db.getMessageById(automationRunQuietNoticeId('run-42', 'turn-item-1'))
      ).toBeUndefined()

      // Simulate restart: detach and re-attach on the same pending prompt -> no duplicate mail.
      firstAttach.abort()
      const afterRestart = harness.attach()
      await flushMicrotasks()
      expect(harness.notified).toHaveLength(1)

      // Clear the prompt, but hold the turn with background work -> still no quiet mail.
      harness.prompts = []
      harness.statusSummary = {
        backgroundTasks: [{ id: 'bg-1', kind: 'command', state: 'working', description: 'build' }]
      }
      harness.emit({
        kind: 'commit',
        source: 'local',
        journal: null,
        commit: {
          publication: {
            items: [
              { itemId: 'prompt-1', body: { kind: 'approval', resolution: { state: 'approved' } } }
            ],
            cards: []
          }
        }
      })
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS + 60_000)
      expect(
        harness.db.getMessageById(automationRunQuietNoticeId('run-42', 'turn-item-1'))
      ).toBeUndefined()

      // Background work finishes; publication re-arms the 10-minute quiet timer.
      harness.statusSummary = undefined
      harness.emit({
        kind: 'commit',
        source: 'local',
        journal: null,
        commit: {
          publication: {
            items: [{ itemId: 'msg-2', body: { kind: 'message', role: 'assistant', blocks: [] } }],
            cards: []
          }
        }
      })
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS - 1_000)
      expect(
        harness.db.getMessageById(automationRunQuietNoticeId('run-42', 'turn-item-1'))
      ).toBeUndefined()

      await vi.advanceTimersByTimeAsync(1_000)
      await flushMicrotasks()
      const quiet = harness.db.getMessageById(automationRunQuietNoticeId('run-42', 'turn-item-1'))
      expect(quiet).toBeDefined()
      expect(quiet?.to_handle).toBe(STARTER_ADDRESS)
      expect(quiet?.type).toBe('escalation')
      expect(quiet?.priority).toBe('high')
      expect(quiet?.body).toContain('10 min')
      expect(quiet?.body).toContain('orca automations runs --id auto-1')
      expect(quiet?.body).toContain('orca automations cancel-run --id auto-1 --run run-42')
      expect(harness.notified).toHaveLength(2)

      afterRestart.abort()
    } finally {
      harness.db.close()
    }
  })

  it('ignores prompts from another turn or ended generation in a shared chat', async () => {
    const harness = createHarness()
    try {
      const otherTurnPrompt = approvalPrompt('prompt-other', 'Other turn tool', 'turn-other')
      const staleGenPrompt = approvalPrompt('prompt-stale', 'Stale generation tool', 'turn-item-1')
      harness.stalePromptIds.add('prompt-stale')
      harness.prompts = [otherTurnPrompt, staleGenPrompt]

      const attached = harness.attach()
      await flushMicrotasks()

      expect(
        harness.db.getMessageById(automationRunPromptNoticeId('run-42', 'prompt-other'))
      ).toBeUndefined()
      expect(
        harness.db.getMessageById(automationRunPromptNoticeId('run-42', 'prompt-stale'))
      ).toBeUndefined()
      expect(harness.notified).toEqual([])

      // Once a current prompt appears in the run's own turn, it mails once.
      const ownPrompt = approvalPrompt('prompt-own', 'Run own tool', 'turn-item-1')
      harness.prompts = [otherTurnPrompt, staleGenPrompt, ownPrompt]
      harness.emit({
        kind: 'commit',
        source: 'local',
        journal: null,
        commit: { publication: { items: [ownPrompt], cards: [] } }
      })
      await flushMicrotasks()

      expect(
        harness.db.getMessageById(automationRunPromptNoticeId('run-42', 'prompt-own'))
      ).toBeDefined()
      expect(harness.notified).toEqual([{ handle: STARTER_ADDRESS, type: 'escalation' }])
      attached.abort()
    } finally {
      harness.db.close()
    }
  })

  it('avoids repeated currentWork and SQLite lookups across streaming commits while a prompt is pending', async () => {
    const harness = createHarness()
    const getByIdSpy = vi.spyOn(harness.db, 'getMessageById')
    try {
      harness.prompts = [approvalPrompt('prompt-1', 'Run build')]
      const attached = harness.attach()
      await flushMicrotasks()

      expect(harness.currentWorkCalls).toBe(1)
      expect(getByIdSpy).toHaveBeenCalledTimes(1)

      for (let i = 0; i < 100; i += 1) {
        harness.emit({
          kind: 'commit',
          source: 'local',
          journal: null,
          commit: {
            publication: {
              items: [
                { itemId: `msg-${i}`, body: { kind: 'message', role: 'assistant', blocks: [] } }
              ],
              cards: []
            }
          }
        })
      }
      await flushMicrotasks()
      expect(harness.currentWorkCalls).toBe(1)
      expect(getByIdSpy).toHaveBeenCalledTimes(1)

      // Control: resolving the prompt clears hasPendingPrompt and re-arms the quiet timer.
      harness.prompts = []
      harness.emit({
        kind: 'commit',
        source: 'local',
        journal: null,
        commit: {
          publication: {
            items: [
              { itemId: 'prompt-1', body: { kind: 'approval', resolution: { state: 'approved' } } }
            ],
            cards: []
          }
        }
      })
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS)
      await flushMicrotasks()
      expect(
        harness.db.getMessageById(automationRunQuietNoticeId('run-42', 'turn-item-1'))
      ).toBeDefined()
      attached.abort()
    } finally {
      harness.db.close()
    }
  })

  it('derives bot Home Chat when a bot run is in another chat and skips self or unowned runs', () => {
    const bots = [{ id: 'bot-1', chatSessionId: BOT_HOME_SESSION }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recipient lookup reads only bot.botId
    const botAuto = { bot: { botId: 'bot-1' } } as Pick<Automation, 'bot'>

    // Bot run in a separate conversation -> Home Chat
    expect(
      resolveAutomationRunNoticeRecipient(
        { startedBy: undefined, chatSessionId: RUN_CHAT_SESSION },
        botAuto,
        bots
      )
    ).toBe(BOT_HOME_SESSION)

    // Bot run inside its own Home Chat -> nobody
    expect(
      resolveAutomationRunNoticeRecipient(
        { startedBy: undefined, chatSessionId: BOT_HOME_SESSION },
        botAuto,
        bots
      )
    ).toBeNull()

    // Manual run with no starter and no bot -> nobody
    expect(
      resolveAutomationRunNoticeRecipient(
        { startedBy: undefined, chatSessionId: RUN_CHAT_SESSION },
        undefined,
        bots
      )
    ).toBeNull()

    // Starter overrides bot Home Chat
    expect(
      resolveAutomationRunNoticeRecipient(
        { startedBy: { sessionId: STARTER_SESSION }, chatSessionId: RUN_CHAT_SESSION },
        botAuto,
        bots
      )
    ).toBe(STARTER_SESSION)
  })

  it('sends one blocked escalation mail for a terminal run that stops on a blocked prompt', async () => {
    const db = new OrchestrationDb(':memory:')
    const notified: { handle: string; type: string }[] = []
    try {
      const terminalRun = makeRun({
        id: 'run-term-1',
        sessionKind: 'terminal',
        chatSessionId: null,
        terminalPaneKey: 'pane-1',
        startedBy: { sessionId: BOT_HOME_SESSION }
      })
      const observer = createRuntimeAutomationRunTerminalObserver(
        {
          getTerminalHandleForPaneKey: () => 'term-1',
          waitForTerminal: async () => ({
            satisfied: false,
            blockedReason: 'agent-interactive-prompt'
          }),
          readTerminal: async () => ({ tail: ['Allow tool? [y/N]'] }),
          canOpenRunTerminals: () => true
        },
        undefined,
        (run, blockedReason, error) => {
          const recipient = resolveAutomationRunNoticeRecipient(run, undefined, [])
          if (recipient) {
            notifyAutomationRunTerminalBlocked(
              {
                getDb: () => db,
                notify: (handle, type) => notified.push({ handle, type })
              },
              recipient,
              run,
              'Deploy check',
              blockedReason,
              error
            )
          }
        }
      )
      const observation = await observer.observeCompletion('term-1', {
        signal: new AbortController().signal,
        run: terminalRun
      })
      expect(observation.status).toBe('dispatch_failed')
      const mail = db.getMessageById(
        automationRunBlockedNoticeId('run-term-1', 'agent-interactive-prompt')
      )
      expect(mail).toBeDefined()
      expect(mail?.to_handle).toBe(BOT_HOME_ADDRESS)
      expect(mail?.type).toBe('escalation')
      expect(mail?.priority).toBe('high')
      expect(mail?.body).toContain('agent-interactive-prompt')
      expect(mail?.body).toContain('orca automations cancel-run --id auto-1 --run run-term-1')
      expect(notified).toEqual([{ handle: BOT_HOME_ADDRESS, type: 'escalation' }])
    } finally {
      db.close()
    }
  })
})
