import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  type ConnectorEvent
} from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { toConnectorEvent } from '../connector-cloud/connector-event-wire'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'

const SESSION_ID = 'bot-thread-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'bot-home-1'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const THREAD = { source: 'slack' as const, externalId: 'T0TEAM:C0ORCA:1794827703.256489:U0BOT' }
const CLOUD_FEATURES = new Set<string>([CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE])
const CURSOR = { epoch: 'e1', sequence: 20 }
const FIXED_NOW = 1_800_000_000_000
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKTREE_ID,
  workspaceKind: 'folder'
}

const BASE_LINK: ExternalConversationLink = {
  ...THREAD,
  sessionId: SESSION_ID,
  agent: 'claude',
  paneKey: PANE_KEY,
  bot: { kind: 'bot', botId: 'bot-1' },
  place: '#orca',
  createdAt: 100
}

type TurnCompletionEmit = Parameters<ConversationChat['subscribeTurnCompletions']>[0]['emit']

function messageItem(
  itemId: string,
  body: AgentJournalMessageItem,
  seq = 1
): AgentJournalRenderItem {
  return { itemId, revision: 1, sequence: seq, observedAt: seq, body }
}

function approvalItem(itemId: string, seq = 2): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: seq,
    observedAt: seq,
    body: {
      kind: 'approval',
      toolName: 'Bash',
      displayName: 'Bash',
      title: 'Run command',
      detail: null,
      options: [
        { id: 'allow', label: 'Allow' },
        { id: 'deny', label: 'Deny' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function mailOpener(itemId: string, toConversation: boolean): AgentJournalRenderItem {
  return messageItem(itemId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Agent mail handoff' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'agent:layout-owner', terminalHandle: null, orcaSessionId: null },
          name: 'Layout owner',
          relation: toConversation ? 'worker' : 'none',
          ...(toConversation ? { toConversation: true as const } : {})
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: toConversation ? 'run:run-1' : 'agent:bot-thread-chat-1',
        dispatchId: null,
        messages: [{ messageId: `msg-${itemId}`, runId: 'run-1', from: 'agent:layout-owner' }]
      }
    }
  })
}

function slackOpener(itemId: string): AgentJournalRenderItem {
  return messageItem(itemId, {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    connectorConversation: THREAD,
    blocks: [{ type: 'text', text: 'check deploy' }]
  })
}

function statusRow(
  state: 'working' | 'blocked' | 'done',
  stateStartedAt: number
): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    state,
    prompt: '',
    connectionId: null,
    receivedAt: stateStartedAt,
    stateStartedAt,
    structuredHost: 'owned'
  }
}

type Harness = {
  store: ExternalConversationLinkStore
  link: () => ExternalConversationLink
  startSeam: () => {
    seam: ExternalConversationSeam
    host: ExternalConversationHost
    events: ConversationEvent[]
    wireEvents: () => ConnectorEvent[]
    snapshots: ConversationSnapshot[]
    release: () => void
  }
  setRow: (row: AgentStatusIpcPayload | null) => void
  setActiveTurn: (
    opener: AgentJournalRenderItem | null,
    prompt?: AgentJournalRenderItem | null
  ) => void
  emitPrompt: () => void
  emitCompletion: (input: {
    turnId: string
    opener: AgentJournalRenderItem
    outcome: AgentJournalTurnOutcome
    at: number
    assistantText?: string
    failure?: AgentSessionFailureFact
  }) => Promise<void>
  cleanup: () => void
}

function createHarness(initialLink: ExternalConversationLink = BASE_LINK): Harness {
  const db = new OrchestrationDb(':memory:')
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [{ ...initialLink }]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }

  let currentRow: AgentStatusIpcPayload | null = null
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const completionListeners = new Set<TurnCompletionEmit>()
  let activeTurnOpener: AgentJournalRenderItem | null = null
  let pendingApproval: AgentJournalRenderItem | null = null
  let journalItems: AgentJournalRenderItem[] = []
  let readDone: (() => void) | null = null
  const seams: ExternalConversationSeam[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only the methods exercised by ExternalConversationSeam.
  const chat = {
    deps: {
      store: {
        getConversation: (sessionId: string) =>
          sessionId === SESSION_ID ? { currentFence: 1 } : null
      }
    },
    send: async (_caller: unknown, input: { beforeRun?: () => void }) => {
      input.beforeRun?.()
      return { ok: true as const, value: {} }
    },
    conversation: async () => ({
      journal: { queuedMessages: { returned: async () => [] } }
    }),
    publishedWork: (sessionId: string) =>
      sessionId === SESSION_ID
        ? {
            working: currentRow?.state === 'working',
            activeTurnOpener,
            // As the host publishes it: the provider turn its opener opened.
            ...(activeTurnOpener ? { activeTurn: { item: activeTurnOpener } } : {}),
            actionablePrompts: pendingApproval ? [pendingApproval] : []
          }
        : undefined,
    subscribeTurnCompletions: (subscriber: { emit: TurnCompletionEmit }) => {
      completionListeners.add(subscriber.emit)
      return () => completionListeners.delete(subscriber.emit)
    },
    journalReads: async () => ({
      operationWindow: async () => {
        const snapshot = { items: journalItems, submissions: [], cursor: CURSOR }
        readDone?.()
        return { snapshot }
      },
      canonicalItemIds: async (ids: readonly string[]) =>
        ids.map((itemId) => ({ itemId, canonicalItemId: itemId })),
      turnAttribution: async () => {
        readDone?.()
        return {
          cursor: CURSOR,
          turnItemId: 'turn-row',
          opener: activeTurnOpener ?? journalItems[0] ?? null,
          stamps: [],
          messages: activeTurnOpener ? [activeTurnOpener] : []
        }
      }
    })
  } as unknown as ConversationChat

  const host: ExternalConversationHost = {
    chat: {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    },
    bots: {
      refusal: () => null,
      open: async () => ({
        worktreeId: WORKTREE_ID,
        sessionId: SESSION_ID,
        agent: 'claude'
      }),
      workLinks: async () => []
    }
  }

  const startSeam = () => {
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: (paneKey) => (paneKey === PANE_KEY ? currentRow : null),
      onAgentPaneChange: (listener) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      },
      promptsAudience: () => true
    })
    seams.push(seam)
    const events: ConversationEvent[] = []
    const snapshots: ConversationSnapshot[] = []
    const release = seam.watch(host, (event) => {
      if (event.kind === 'snapshot') {
        snapshots.push(event)
      } else {
        events.push(event)
      }
    })
    return {
      seam,
      host,
      events,
      wireEvents: () =>
        events.flatMap((event) => {
          const wire = toConnectorEvent(event, CLOUD_FEATURES)
          return wire ? [wire] : []
        }),
      snapshots,
      release
    }
  }

  return {
    store,
    link: () => folderRecord.externalConversations![0]!,
    startSeam,
    setRow: (row) => {
      currentRow = row
      for (const listener of paneListeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey on AgentPaneChange.
        listener({ paneKey: PANE_KEY } as AgentPaneChange)
      }
    },
    setActiveTurn: (opener, prompt = null) => {
      activeTurnOpener = opener
      pendingApproval = prompt
    },
    emitPrompt: () => {
      for (const emit of completionListeners) {
        emit({
          type: 'prompt',
          prompt: {
            scope: SCOPE,
            sessionId: SESSION_ID,
            promptId: pendingApproval?.itemId ?? 'approval',
            raisedAt: currentRow?.stateStartedAt ?? 1_000
          }
        })
      }
    },
    emitCompletion: async ({ turnId, opener, outcome, at, assistantText, failure }) => {
      journalItems = [
        opener,
        {
          itemId: `turn-row-${turnId}`,
          revision: 1,
          sequence: 10,
          observedAt: 10,
          body: {
            kind: 'turn',
            turnId,
            startedAt: at - 100,
            userItemId: opener.itemId,
            state: outcome === 'cancellation' ? 'interrupted' : 'completed',
            outcome
          }
        },
        ...(assistantText
          ? [
              {
                itemId: `assistant-${turnId}`,
                revision: 1,
                sequence: 15,
                observedAt: 15,
                body: {
                  kind: 'message' as const,
                  role: 'assistant' as const,
                  blocks: [{ type: 'text' as const, text: assistantText }]
                }
              }
            ]
          : [])
      ]
      let journalRead = false
      readDone = () => {
        journalRead = true
      }
      for (const emit of completionListeners) {
        emit({
          type: 'completion',
          completion: {
            scope: SCOPE,
            sessionId: SESSION_ID,
            turnId,
            outcome,
            completedAt: at,
            journalCursor: CURSOR,
            ...(failure ? { failure } : {})
          }
        })
      }
      await expect.poll(() => journalRead).toBe(true)
      await new Promise((resolve) => setImmediate(resolve))
    },
    cleanup: () => {
      for (const seam of seams) {
        seam.dispose('connectors_disabled')
      }
      db.close()
    }
  }
}

let activeHarness: Harness | null = null
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_NOW)
})
afterEach(() => {
  activeHarness?.cleanup()
  activeHarness = null
  vi.useRealTimers()
})

describe('local and adopted turn ends in a thread-linked bot chat', () => {
  it('sends no turn-ended event when a mail-woken Orca-only turn is stopped', async () => {
    const harness = (activeHarness = createHarness())
    const { events, wireEvents } = harness.startSeam()
    const opener = mailOpener('mail-1', false)

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    expect(events).toEqual([])

    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-mail-1',
      opener,
      outcome: 'cancellation',
      at: 2_000
    })

    expect(events).toEqual([])
    expect(wireEvents()).toEqual([])
  })

  it('still sends turn-ended with cancellation when a thread-originated turn is stopped', async () => {
    const harness = (activeHarness = createHarness())
    const { seam, host, events, wireEvents } = harness.startSeam()
    const opener = slackOpener('slack-1')

    // Real ExternalConversationSeam.send marks the chat's turn as a Slack delivery.
    const delivery = await seam.send(host, THREAD, 'delivery-1', { text: 'check deploy' })
    expect(delivery.outcome).toBe('accepted')

    const turnStart = FIXED_NOW + 1_000
    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', turnStart))
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'turn-started',
        at: turnStart,
        deliveryId: 'delivery-1'
      })
    ])

    harness.setRow(statusRow('done', turnStart + 1_000))
    await harness.emitCompletion({
      turnId: 'turn-slack-1',
      opener,
      outcome: 'cancellation',
      at: turnStart + 1_000
    })

    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: turnStart,
        stopReason: 'cancellation',
        origin: 'delivery'
      })
    )
    expect(wireEvents()).toContainEqual(
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: turnStart,
        stopReason: 'cancellation',
        origin: 'delivery'
      })
    )
  })

  it('still sends turn-ended with cancellation when a conversation-report mail turn is stopped', async () => {
    const harness = (activeHarness = createHarness())
    const { events } = harness.startSeam()
    const opener = mailOpener('report-1', true)

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 5_000))
    harness.setRow(statusRow('done', 6_000))
    await harness.emitCompletion({
      turnId: 'turn-report-1',
      opener,
      outcome: 'cancellation',
      at: 6_000
    })

    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: 5_000,
        stopReason: 'cancellation',
        origin: 'delivery'
      })
    )
  })

  it('ends an adopted Orca-only turn across a restart when the snapshot re-adopts it', async () => {
    const harness = (activeHarness = createHarness())
    const first = harness.startSeam()
    const opener = mailOpener('mail-adopted-1', false)
    const prompt = approvalItem('approval-1')

    harness.setActiveTurn(opener, prompt)
    harness.setRow(statusRow('working', 7_000))
    harness.emitPrompt()

    expect(first.events).toEqual([
      expect.objectContaining({ kind: 'turn-started', at: 7_000 }),
      expect.objectContaining({
        kind: 'prompt',
        prompt: expect.objectContaining({ promptId: 'approval-1', raisedBy: 'orca' })
      })
    ])
    expect(harness.link().adoptedTurn).toEqual({ itemId: 'mail-adopted-1', at: 7_000 })

    // Simulate restart: dispose the first seam and mount a fresh one on the same persisted store.
    first.release()
    first.seam.dispose('connectors_disabled')
    harness.setActiveTurn(opener, null)
    const second = harness.startSeam()
    expect(second.snapshots[0]?.conversations[0]).toMatchObject({
      working: true,
      turnId: 7_000
    })

    harness.setRow(statusRow('done', 8_000))
    await harness.emitCompletion({
      turnId: 'turn-adopted-1',
      opener,
      outcome: 'cancellation',
      at: 8_000,
      assistantText: 'should stay in Orca'
    })

    expect(second.events).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: 7_000,
        stopReason: 'cancellation',
        origin: 'local'
      })
    ])
    expect(second.events[0]).not.toHaveProperty('lastAssistantMessage')
    expect(second.wireEvents()).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: 7_000,
        stopReason: 'cancellation',
        origin: 'local'
      })
    ])
    expect(harness.link().adoptedTurn).toBeUndefined()
  })

  it('ends an adopted Orca-only turn across a restart even if the snapshot missed its opener', async () => {
    const harness = (activeHarness = createHarness())
    const first = harness.startSeam()
    const opener = mailOpener('mail-adopted-2', false)

    harness.setActiveTurn(opener, approvalItem('approval-2'))
    harness.setRow(statusRow('working', 9_000))
    harness.emitPrompt()
    expect(harness.link().adoptedTurn).toEqual({ itemId: 'mail-adopted-2', at: 9_000 })

    // Restart where publishedWork and the status row no longer report the running turn at snapshot time.
    first.release()
    first.seam.dispose('connectors_disabled')
    harness.setActiveTurn(null, null)
    harness.setRow(statusRow('done', 10_000))
    const second = harness.startSeam()
    expect(second.snapshots[0]?.conversations[0]).toMatchObject({
      working: false,
      turnId: null
    })

    await harness.emitCompletion({
      turnId: 'turn-adopted-2',
      opener,
      outcome: 'cancellation',
      at: 10_000,
      assistantText: 'should stay in Orca'
    })

    expect(second.events).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: 9_000,
        stopReason: 'cancellation',
        origin: 'local'
      })
    ])
    expect(second.events[0]).not.toHaveProperty('lastAssistantMessage')
    expect(second.wireEvents()).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        turnId: 9_000,
        stopReason: 'cancellation',
        origin: 'local'
      })
    ])
    expect(harness.link().adoptedTurn).toBeUndefined()
  })

  it('clears a stale adoptedTurn without reporting a later unadopted Orca-only turn', async () => {
    const harness = (activeHarness = createHarness({
      ...BASE_LINK,
      adoptedTurn: { itemId: 'old-mail', at: 1_000 }
    }))
    const { events, wireEvents } = harness.startSeam()
    const opener = mailOpener('new-mail', false)

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 11_000))
    harness.setRow(statusRow('done', 12_000))
    await harness.emitCompletion({
      turnId: 'turn-new-mail',
      opener,
      outcome: 'cancellation',
      at: 12_000
    })

    expect(events).toEqual([])
    expect(wireEvents()).toEqual([])
    expect(harness.link().adoptedTurn).toBeUndefined()
  })
})

describe('a watch that opens while an idle delivery waits for its turn (U1a)', () => {
  const PAUSED = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which: 'model', model: 'Gemini 4 Neon' }
  })

  /** A delivery taken by an idle chat whose send waits for dispatch, then a watch reconnecting. */
  async function reconnectedWhilePending(harness: Harness) {
    const first = harness.startSeam()
    const delivery = await first.seam.send(first.host, THREAD, 'delivery-1', { text: 'deploy' })
    expect(delivery.outcome).toBe('accepted')
    harness.setRow(statusRow('working', FIXED_NOW + 1_000))
    first.release()
    const snapshots: ConversationSnapshot[] = []
    const events: ConversationEvent[] = []
    const release = first.seam.watch(first.host, (event) =>
      event.kind === 'snapshot' ? snapshots.push(event) : events.push(event)
    )
    return { snapshots, events, release, firstEvents: first.events }
  }

  it('publishes no working turn for it, so the pause that refuses it leaves nothing to close', async () => {
    const harness = (activeHarness = createHarness())
    const watch = await reconnectedWhilePending(harness)
    expect(watch.snapshots.at(-1)?.conversations[0]).toMatchObject({
      working: false,
      turnId: null
    })
    harness.setRow(statusRow('done', FIXED_NOW + 2_000))
    await harness.emitCompletion({
      turnId: agentJournalSubmissionKey('paused-send'),
      opener: slackOpener('paused-send'),
      outcome: 'failure',
      at: FIXED_NOW + 2_000,
      failure: PAUSED
    })
    // No start was told and no turn id published; without the outbox the paused delivery's own
    // (inherited) legacy end names no turn, so it closes nothing either.
    const turnEvents = [...watch.firstEvents, ...watch.events].flatMap((event) =>
      event.kind === 'turn-started'
        ? [['turn-started', event.at]]
        : event.kind === 'turn-ended'
          ? [['turn-ended', event.turnId]]
          : []
    )
    expect(turnEvents).toEqual([['turn-ended', null]])
    watch.release()
  })

  it('publishes the turn once its provider turn runs', async () => {
    const harness = (activeHarness = createHarness())
    harness.setActiveTurn(slackOpener('slack-1'))
    const watch = await reconnectedWhilePending(harness)
    expect(watch.snapshots.at(-1)?.conversations[0]).toMatchObject({
      working: true,
      turnId: FIXED_NOW + 1_000
    })
    watch.release()
  })
})
