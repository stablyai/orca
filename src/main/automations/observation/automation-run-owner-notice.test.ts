import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatTopoSessionAddress } from '../../../shared/agent-session/identity/topo-session-address'
import { testTopoSessionId } from '../../../shared/agent-session/identity/topo-session-address-test-fixture'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionStatusSummary } from '../../../shared/agent-session/agent-session-wire'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { TopoRuntimeService } from '../../runtime/topo-runtime'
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
import { observeAutomationChatRun } from './observe-automation-chat-run'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'

const NOW = Date.parse('2026-12-10T10:00:00Z')
const STARTER_SESSION = testTopoSessionId('11111111-1111-4111-8111-111111111111')
const RUN_CHAT_SESSION = testTopoSessionId('22222222-2222-4222-8222-222222222222')
const BOT_HOME_SESSION = testTopoSessionId('33333333-3333-4333-8333-333333333333')
const UNRELATED_SESSION = testTopoSessionId('44444444-4444-4444-8444-444444444444')

const STARTER_ADDRESS = formatTopoSessionAddress(STARTER_SESSION)
const BOT_HOME_ADDRESS = formatTopoSessionAddress(BOT_HOME_SESSION)
const UNRELATED_ADDRESS = formatTopoSessionAddress(UNRELATED_SESSION)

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
    body: { kind: 'approval', title, toolName: 'Bash', resolution: { state: 'pending' } }
  } as unknown as AgentJournalRenderItem
}

type ObserverHarness = {
  db: OrchestrationDb
  dbAvailable: boolean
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
    dbAvailable: true,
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
        getOrchestrationDb: () => {
          if (!harness.dbAvailable) {
            throw new Error('db_unavailable')
          }
          return db
        },
        notifyMessageArrived: (handle: string, type: string) => {
          notified.push({ handle, type })
        },
        bots: {
          list: () => [{ id: 'bot-1', chatSessionId: BOT_HOME_SESSION }]
        }
      } as unknown as TopoRuntimeService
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

const QUIET_ID = automationRunQuietNoticeId('run-42', 'turn-item-1')
const msgItem = (itemId: string, turnItemId?: string) => ({
  itemId,
  ...(turnItemId ? { turnScope: { kind: 'turn', turnItemId } } : {}),
  body: { kind: 'message', role: 'assistant', blocks: [] }
})
const commitPub = (items: unknown[]) => ({
  kind: 'commit',
  source: 'local',
  journal: null,
  commit: { publication: { items, cards: [] } }
})

const approvedCommit = commitPub([
  { itemId: 'prompt-1', body: { kind: 'approval', resolution: { state: 'approved' } } }
])

async function withHarness(run: (harness: ObserverHarness) => Promise<void>): Promise<void> {
  const harness = createHarness()
  try {
    await run(harness)
  } finally {
    harness.db.close()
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
    await withHarness(async (harness) => {
      const prompt = approvalPrompt('prompt-1', 'Run rm -rf build')
      harness.prompts = [prompt]

      const firstAttach = harness.attach()
      await flushMicrotasks()

      const promptId = automationRunPromptNoticeId('run-42', 'prompt-1')
      const sent = harness.db.getMessageById(promptId)
      expect(sent).toMatchObject({
        from_handle: AUTOMATION_RUN_OWNER_NOTICE_SENDER,
        to_handle: STARTER_ADDRESS,
        type: 'escalation',
        priority: 'high'
      })
      expect(sent?.subject).toContain('Nightly check')
      for (const expected of [
        'run-42',
        RUN_CHAT_SESSION,
        'Run rm -rf build',
        'topo automations runs --id auto-1',
        'topo automations cancel-run --id auto-1 --run run-42'
      ]) {
        expect(sent?.body).toContain(expected)
      }
      expect(harness.notified).toEqual([{ handle: STARTER_ADDRESS, type: 'escalation' }])
      expect(harness.db.getUnreadDirectMessageTypes(UNRELATED_ADDRESS)).toEqual([])

      // Quiet timer must stay off while a prompt is pending.
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS + 60_000)
      expect(harness.db.getMessageById(QUIET_ID)).toBeUndefined()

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
      harness.emit(approvedCommit)
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS + 60_000)
      expect(harness.db.getMessageById(QUIET_ID)).toBeUndefined()

      // Background work finishes; publication re-arms the 10-minute quiet timer.
      harness.statusSummary = undefined
      harness.emit(commitPub([msgItem('msg-2')]))
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS - 1_000)
      expect(harness.db.getMessageById(QUIET_ID)).toBeUndefined()

      await vi.advanceTimersByTimeAsync(1_000)
      await flushMicrotasks()
      const quiet = harness.db.getMessageById(QUIET_ID)
      expect(quiet).toMatchObject({
        to_handle: STARTER_ADDRESS,
        type: 'escalation',
        priority: 'high'
      })
      expect(quiet?.body).toContain('10 min')
      expect(quiet?.body).toContain('topo automations runs --id auto-1')
      expect(quiet?.body).toContain('topo automations cancel-run --id auto-1 --run run-42')
      expect(harness.notified).toHaveLength(2)
      afterRestart.abort()
    })
  })

  it('ignores prompts from another turn or ended generation in a shared chat', async () => {
    await withHarness(async (harness) => {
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
      const ownPrompt = approvalPrompt('prompt-own', 'Run own tool', 'turn-item-1')
      harness.prompts = [otherTurnPrompt, staleGenPrompt, ownPrompt]
      harness.emit(commitPub([ownPrompt]))
      await flushMicrotasks()
      expect(
        harness.db.getMessageById(automationRunPromptNoticeId('run-42', 'prompt-own'))
      ).toBeDefined()
      expect(harness.notified).toEqual([{ handle: STARTER_ADDRESS, type: 'escalation' }])
      attached.abort()
    })
  })

  it('avoids repeated currentWork and SQLite lookups across streaming commits while a prompt is pending', async () => {
    await withHarness(async (harness) => {
      const getByIdSpy = vi.spyOn(harness.db, 'getMessageById')
      harness.prompts = [approvalPrompt('prompt-1', 'Run build')]
      const attached = harness.attach()
      await flushMicrotasks()
      expect(harness.currentWorkCalls).toBe(1)
      expect(getByIdSpy).toHaveBeenCalledTimes(1)
      for (let i = 0; i < 100; i += 1) {
        harness.emit(commitPub([msgItem(`msg-${i}`)]))
      }
      await flushMicrotasks()
      expect(harness.currentWorkCalls).toBe(1)
      expect(getByIdSpy).toHaveBeenCalledTimes(1)
      harness.prompts = []
      harness.emit(approvedCommit)
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS)
      await flushMicrotasks()
      expect(harness.db.getMessageById(QUIET_ID)).toBeDefined()
      attached.abort()
    })
  })

  it('retries a failed quiet notice with bounded attempts and preserves deadline on queue-only commits', async () => {
    await withHarness(async (harness) => {
      const attached = harness.attach()
      await flushMicrotasks()
      await vi.advanceTimersByTimeAsync(AUTOMATION_RUN_QUIET_MS - 60_000)
      harness.emit(commitPub([]))
      harness.emit(commitPub([msgItem('other-msg', 'turn-other')]))
      harness.dbAvailable = false
      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(harness.db.getMessageById(QUIET_ID)).toBeUndefined()
      harness.dbAvailable = true
      await vi.advanceTimersByTimeAsync(30_000)
      await flushMicrotasks()
      expect(harness.db.getMessageById(QUIET_ID)).toBeDefined()
      expect(harness.notified).toEqual([{ handle: STARTER_ADDRESS, type: 'escalation' }])
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await flushMicrotasks()
      expect(harness.notified).toHaveLength(1)
      attached.abort()
    })
  })

  it('derives bot Home Chat when a bot run is in another chat and skips self or unowned runs', () => {
    const bots = [{ id: 'bot-1', chatSessionId: BOT_HOME_SESSION }]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recipient lookup reads only bot.botId
    const botAuto = { bot: { botId: 'bot-1' } } as Pick<Automation, 'bot'>
    const resolve = (
      run: { startedBy?: { sessionId: string }; chatSessionId: string | null },
      auto?: Pick<Automation, 'bot'>
    ) => resolveAutomationRunNoticeRecipient(run, auto, bots)

    expect([
      resolve({ chatSessionId: RUN_CHAT_SESSION }, botAuto),
      resolve({ chatSessionId: BOT_HOME_SESSION }, botAuto),
      resolve({ chatSessionId: RUN_CHAT_SESSION }),
      resolve(
        { startedBy: { sessionId: STARTER_SESSION }, chatSessionId: RUN_CHAT_SESSION },
        botAuto
      )
    ]).toEqual([BOT_HOME_SESSION, null, null, STARTER_SESSION])
  })

  it('sends one blocked escalation mail for a terminal run that stops on a blocked prompt', async () => {
    await withHarness(async ({ db, notified }) => {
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
              { getDb: () => db, notify: (handle, type) => notified.push({ handle, type }) },
              recipient,
              run,
              'Deploy check',
              blockedReason,
              error
            )
          }
        }
      )
      const observationPromise = observer.observeCompletion('term-1', {
        signal: new AbortController().signal,
        run: terminalRun,
        inputWaitTimeoutMs: 2_000
      })
      await vi.advanceTimersByTimeAsync(2_000)
      const observation = await observationPromise
      expect(observation.status).toBe('dispatch_failed')
      const mail = db.getMessageById(
        automationRunBlockedNoticeId('run-term-1', 'agent-interactive-prompt')
      )
      expect(mail).toMatchObject({
        to_handle: BOT_HOME_ADDRESS,
        type: 'escalation',
        priority: 'high'
      })
      expect(mail?.body).toContain('agent-interactive-prompt')
      expect(mail?.body).toContain('topo automations cancel-run --id auto-1 --run run-term-1')
      expect(notified).toEqual([{ handle: BOT_HOME_ADDRESS, type: 'escalation' }])
    })
  })
})
