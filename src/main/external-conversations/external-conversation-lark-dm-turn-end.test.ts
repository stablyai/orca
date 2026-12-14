import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import type { LinkableChat } from './external-conversation-chat-delivery'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { writeLink } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import { LarkMirror } from '../lark/lark-mirror'

const SESSION_ID = 'bot-dm-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'bot-home-1'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const APP = 'cli_a1b2c3d4e5f60001'
const LARK_DM = { source: 'lark' as const, externalId: `${APP}:oc_dm_ada` }
const MEMBER_DM = { source: 'lark' as const, externalId: `${APP}:oc_dm_bob` }
const OWNER_OPEN_ID = 'ou_owner_ada'
const MEMBER_OPEN_ID = 'ou_member_bob'
const DM_CHAT: LinkableChat = {
  worktreeId: WORKTREE_ID,
  sessionId: SESSION_ID,
  agent: 'claude',
  bot: { kind: 'bot-chat', botId: 'bot-1' }
}
const CURSOR = { epoch: 'e1', sequence: 20 }
const REFUSAL = '[lark-bridge] unasked turn not mirrored: the DM is not the owner’s'
const FIXED_NOW = 1_800_000_000_000
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKTREE_ID,
  workspaceKind: 'folder'
}

// The owner's Feishu/Lark DM runs in the bot's Chat (bot-chat), unlike a group thread (bot).
const BASE_LINK: ExternalConversationLink = {
  ...LARK_DM,
  sessionId: SESSION_ID,
  agent: 'claude',
  paneKey: PANE_KEY,
  bot: { kind: 'bot-chat', botId: 'bot-1' },
  place: 'DM',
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

// A worker's report waking the chat: mail finishing the conversation's ask, not an inbound delivery.
function reportOpener(itemId: string): AgentJournalRenderItem {
  return messageItem(itemId, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Worker report' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'agent:worker', terminalHandle: null, orcaSessionId: null },
          name: 'Worker',
          relation: 'worker',
          toConversation: true as const
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:run-1',
        dispatchId: null,
        messages: [{ messageId: `msg-${itemId}`, runId: 'run-1', from: 'agent:worker' }]
      }
    }
  })
}

// A person the router admitted on a Lark DM: its owner gate decided `role` on the open id.
function larkAsker(userId: string, role: 'owner' | 'member'): ConnectorAsker {
  return {
    userId,
    name: userId,
    role,
    place: { kind: 'direct_message', id: userId },
    text: 'check deploy',
    context: []
  }
}

function statusRow(state: 'working' | 'done', stateStartedAt: number): AgentStatusIpcPayload {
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

function createHarness(
  // null: no link yet, as before the first DM written to this chat.
  opener: ExternalConversationLink['opener'] | null = {
    role: 'owner',
    dm: true,
    openId: OWNER_OPEN_ID
  }
) {
  const db = new OrchestrationDb(':memory:')
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: opener ? [{ ...BASE_LINK, opener }] : []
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
  let journalItems: AgentJournalRenderItem[] = []
  let readDone: (() => void) | null = null
  const seams: ExternalConversationSeam[] = []
  let larkMirror: LarkMirror | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only the methods the seam exercises.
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
    conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
    publishedWork: (sessionId: string) =>
      sessionId === SESSION_ID
        ? { working: currentRow?.state === 'working', activeTurnOpener, actionablePrompts: [] }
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
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'claude' }),
      workLinks: async () => []
    }
  }

  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => (paneKey === PANE_KEY ? currentRow : null),
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => true,
    larkMirror: () => larkMirror
  })
  seams.push(seam)
  larkMirror = new LarkMirror({ store, emitTurnEnd: (event) => seam.tellTurnEnd(event) })
  const events: ConversationEvent[] = []
  const release = seam.watch(host, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
    }
  })

  return {
    seam,
    host,
    events,
    store,
    mirror: () => larkMirror,
    /** The link stored for a conversation, as the seam wrote it (re-parsed, so a stripped field is gone). */
    link: (key: typeof LARK_DM) =>
      folderRecord.externalConversations?.find(
        (link) => link.source === key.source && link.externalId === key.externalId
      ),
    workspace: { worktreeId: WORKTREE_ID, sshHostId: null },
    setRow: (row: AgentStatusIpcPayload | null) => {
      currentRow = row
      for (const listener of paneListeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey on AgentPaneChange.
        listener({ paneKey: PANE_KEY } as AgentPaneChange)
      }
    },
    setActiveTurn: (opener: AgentJournalRenderItem | null) => {
      activeTurnOpener = opener
    },
    emitCompletion: async (input: {
      turnId: string
      opener: AgentJournalRenderItem
      outcome: AgentJournalTurnOutcome
      at: number
      assistantText?: string
      waitForJournalRead?: boolean
    }) => {
      journalItems = [
        input.opener,
        {
          itemId: `turn-row-${input.turnId}`,
          revision: 1,
          sequence: 10,
          observedAt: 10,
          body: {
            kind: 'turn',
            turnId: input.turnId,
            startedAt: input.at - 100,
            userItemId: input.opener.itemId,
            state: input.outcome === 'cancellation' ? 'interrupted' : 'completed',
            outcome: input.outcome
          }
        },
        ...(input.assistantText
          ? [
              {
                itemId: `assistant-${input.turnId}`,
                revision: 1,
                sequence: 15,
                observedAt: 15,
                body: {
                  kind: 'message' as const,
                  role: 'assistant' as const,
                  blocks: [{ type: 'text' as const, text: input.assistantText }]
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
            turnId: input.turnId,
            outcome: input.outcome,
            completedAt: input.at,
            journalCursor: CURSOR
          }
        })
      }
      if (input.waitForJournalRead !== false) {
        await expect.poll(() => journalRead).toBe(true)
      }
      await new Promise((resolve) => setImmediate(resolve))
    },
    cleanup: () => {
      release()
      for (const s of seams) {
        s.dispose('connectors_disabled')
      }
      db.close()
    }
  }
}

let activeHarness: ReturnType<typeof createHarness> | null = null
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXED_NOW)
})
afterEach(() => {
  activeHarness?.cleanup()
  activeHarness = null
  // Restored here, not after each test's assertions: a red run must not leak console mocks.
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a turn the Feishu/Lark owner DM did not ask for', () => {
  it('mirrors the reply of a report-woken turn to the DM', async () => {
    const harness = (activeHarness = createHarness())
    const opener = reportOpener('report-1')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    // The DM never asked for this turn: no turn-started reaches it.
    expect(harness.events).toEqual([])

    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-report-1',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Worker result: the deploy is healthy.'
    })

    expect(harness.events).toContainEqual(
      expect.objectContaining({
        kind: 'turn-ended',
        origin: 'local',
        mirror: true,
        lastAssistantMessage: 'Worker result: the deploy is healthy.'
      })
    )
  })

  it('carries a run’s explicit Feishu result target to the mirror event', async () => {
    const harness = (activeHarness = createHarness())
    const opener = messageItem('run-1', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Nightly check: review the queue' }],
      origin: 'automation-run',
      automationRun: {
        runId: 'run-1',
        automation: {
          id: 'auto-1',
          name: 'Nightly check',
          enabled: true,
          nextRunAt: 2,
          updatedAt: 1,
          dtstart: 1,
          rrule: 'FREQ=DAILY',
          workspaceId: FOLDER_ID
        },
        trigger: 'scheduled',
        scheduledFor: 1,
        instructionsLength: 'Nightly check: '.length,
        resultTarget: { kind: 'feishu-owner-dm' }
      }
    })

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-run-1',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Owner message: the queue is clear.'
    })

    expect(harness.events).toContainEqual(
      expect.objectContaining({
        kind: 'turn-ended',
        mirror: 'run-posts-feishu'
      })
    )
  })

  it('carries no result target for a turn that did not choose one', async () => {
    const harness = (activeHarness = createHarness())
    const opener = messageItem('run-2', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Nightly check: review the queue' }],
      origin: 'automation-run',
      automationRun: {
        runId: 'run-2',
        automation: {
          id: 'auto-1',
          name: 'Nightly check',
          enabled: true,
          nextRunAt: 2,
          updatedAt: 1,
          dtstart: 1,
          rrule: 'FREQ=DAILY',
          workspaceId: FOLDER_ID
        },
        trigger: 'scheduled',
        scheduledFor: 1,
        instructionsLength: 'Nightly check: '.length
      }
    })

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-run-2',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Owner message: the queue is clear.'
    })

    const ended = harness.events.find(
      (event) => event.kind === 'turn-ended' && event.mirror !== undefined
    )
    expect(ended && ended.kind === 'turn-ended' ? ended.mirror : undefined).toBe(true)
  })

  it('does not mirror a turn that answered an inbound delivery', async () => {
    const harness = (activeHarness = createHarness())
    const opener = reportOpener('asked-1')

    // A real delivery marks the chat's turn as the conversation's.
    const delivery = await harness.seam.send(harness.host, LARK_DM, 'delivery-1', {
      text: 'check deploy'
    })
    expect(delivery.outcome).toBe('accepted')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 3_000))
    harness.setRow(statusRow('done', 4_000))
    await harness.emitCompletion({
      turnId: 'turn-asked-1',
      opener,
      outcome: 'success',
      at: 4_000,
      assistantText: 'Asked answer.'
    })

    const ended = harness.events.filter((e) => e.kind === 'turn-ended')
    expect(ended.length).toBeGreaterThan(0)
    for (const event of ended) {
      expect(event).not.toHaveProperty('mirror')
    }
  })

  it('does not mirror a report-woken turn when the bound DM is a member’s', async () => {
    const harness = (activeHarness = createHarness({
      role: 'member',
      dm: true,
      openId: 'ou_member_bob'
    }))
    const opener = reportOpener('report-member')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-member',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Worker result: private to the owner.',
      // A non-owner bot-chat turn ends without a journal read: nothing is released to the DM.
      waitForJournalRead: false
    })

    expect(harness.events).not.toContainEqual(
      expect.objectContaining({ kind: 'turn-ended', mirror: true })
    )
  })

  it('does not mirror a report-woken turn when the bound DM is a member’s, and logs the refusal once', async () => {
    const harness = (activeHarness = createHarness({
      role: 'member',
      dm: true,
      openId: MEMBER_OPEN_ID
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const opener = reportOpener('report-member')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 1_000))
    harness.setRow(statusRow('done', 2_000))
    await harness.emitCompletion({
      turnId: 'turn-member',
      opener,
      outcome: 'success',
      at: 2_000,
      assistantText: 'Worker result: private to the owner.',
      // A non-owner bot-chat turn ends without a journal read: nothing is released to the DM.
      waitForJournalRead: false
    })

    // The owner's silent loss is observable: the first turn-end refusal names the app and the conversation.
    expect(warn.mock.calls).toContainEqual([
      REFUSAL,
      { appId: APP, externalId: LARK_DM.externalId }
    ])

    // A chatty member DM keeps ending turns of the same DM, which is one loss, not one per turn.
    const laterOpener = reportOpener('report-member-later')
    harness.setActiveTurn(laterOpener)
    harness.setRow(statusRow('working', 3_000))
    harness.setRow(statusRow('done', 4_000))
    await harness.emitCompletion({
      turnId: 'turn-member-later',
      opener: laterOpener,
      outcome: 'success',
      at: 4_000,
      assistantText: 'Worker result: still private to the owner.',
      waitForJournalRead: false
    })

    expect(warn.mock.calls.filter(([message]) => message === REFUSAL)).toHaveLength(1)
    expect(debug.mock.calls).toContainEqual([
      REFUSAL,
      { appId: APP, externalId: LARK_DM.externalId }
    ])
  })

  it('logs no refusal for a member’s DM turn the reply outbox delivers', async () => {
    const harness = (activeHarness = createHarness({
      role: 'member',
      dm: true,
      openId: MEMBER_OPEN_ID
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const opener = reportOpener('asked-member-1')

    // The member asked this turn, so the outbox owns its answer.
    const delivery = await harness.seam.send(harness.host, LARK_DM, 'delivery-1', {
      text: 'check deploy'
    })
    expect(delivery.outcome).toBe('accepted')

    harness.setActiveTurn(opener)
    harness.setRow(statusRow('working', 3_000))
    harness.setRow(statusRow('done', 4_000))
    await harness.emitCompletion({
      turnId: 'turn-asked-member-1',
      opener,
      outcome: 'success',
      at: 4_000,
      assistantText: 'Asked answer.'
    })

    // Delivered normally, so no mirror refusal can be true of it: none is logged.
    expect(warn.mock.calls.filter(([message]) => message === REFUSAL)).toEqual([])
    const ended = harness.events.filter((e) => e.kind === 'turn-ended')
    expect(ended.length).toBeGreaterThan(0)
    for (const event of ended) {
      expect(event).not.toHaveProperty('mirror')
    }
  })

  it('stamps the opener from the admitted asker, and a stale or displaced stamp heals', () => {
    const harness = (activeHarness = createHarness(null))
    const owner = larkAsker(OWNER_OPEN_ID, 'owner')
    const member = larkAsker(MEMBER_OPEN_ID, 'member')
    const mirrored = () => harness.mirror()?.turnEnded(SESSION_ID, false) !== null

    // The owner DMs the bot: the link is stamped from the delivery the router admitted as the owner.
    harness.seam.linkChat(LARK_DM, DM_CHAT, 'check deploy', owner)
    expect(harness.link(LARK_DM)?.opener).toEqual({
      role: 'owner',
      dm: true,
      name: OWNER_OPEN_ID,
      openId: OWNER_OPEN_ID
    })
    expect(mirrored()).toBe(true)

    // An older build re-wrote the link, dropping the opener's owner id: the owner's next DM heals it,
    // so the posting-time owner proof has an id to match again instead of refusing forever.
    const kept = harness.link(LARK_DM)!
    writeLink(harness.store, harness.workspace, { ...kept, opener: { role: 'owner', dm: true } })
    harness.seam.linkChat(LARK_DM, DM_CHAT, 'check deploy', owner)
    expect(harness.link(LARK_DM)?.opener?.openId).toBe(OWNER_OPEN_ID)

    // A member DMs the bot: their DM displaces the owner's on the shared chat, stamped as theirs —
    // the owner's opener is never carried across to another peer's DM.
    harness.seam.linkChat(MEMBER_DM, DM_CHAT, 'hi', member)
    expect(harness.link(MEMBER_DM)?.opener).toEqual({
      role: 'member',
      dm: true,
      name: MEMBER_OPEN_ID,
      openId: MEMBER_OPEN_ID
    })

    // That stamp loses its id too (an older build re-wrote the link without it): the member's own next
    // DM restores it. Only a stamp that kept no owner id may be replaced by its own peer's admission,
    // so the id-less stamp is what makes the restore leg happen at all.
    writeLink(harness.store, harness.workspace, {
      ...harness.link(MEMBER_DM)!,
      opener: { role: 'member', dm: true, name: MEMBER_OPEN_ID }
    })
    expect(harness.link(MEMBER_DM)?.opener?.openId).toBeUndefined()
    harness.seam.linkChat(MEMBER_DM, DM_CHAT, 'hi', member)
    expect(harness.link(MEMBER_DM)?.opener).toEqual({
      role: 'member',
      dm: true,
      name: MEMBER_OPEN_ID,
      openId: MEMBER_OPEN_ID
    })

    // A member's DM never mirrors, and the refusal says so, naming the app and the conversation.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(harness.mirror()?.turnEnded(SESSION_ID, false)).toBeNull()
    expect(warn.mock.calls).toContainEqual([
      REFUSAL,
      { appId: APP, externalId: MEMBER_DM.externalId }
    ])

    // That peer becomes the paired owner: their existing link heals to owner, so the mirror returns.
    harness.seam.linkChat(MEMBER_DM, DM_CHAT, 'hi', larkAsker(MEMBER_OPEN_ID, 'owner'))
    expect(harness.link(MEMBER_DM)?.opener?.role).toBe('owner')
    expect(mirrored()).toBe(true)
  })
})
