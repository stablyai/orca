import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import { HOST_CLOCK, type ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'

const FIXED_NOW = 1_800_000_000_000
const SESSION_ID = 'next-prompt-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'next-prompt-home-1'
const THREAD = { source: 'telegram' as const, externalId: '900001:dm' }
const SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: folderWorkspaceKey(FOLDER_ID),
  workspaceKind: 'folder'
}

type PromptRaised = {
  type: 'prompt'
  prompt: {
    scope: AgentSessionExecutionLocation
    sessionId: string
    promptId: string
    raisedAt: number
  }
}

function approval(itemId: string, observedAt = 2): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 2,
    observedAt,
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

const OPENER: AgentJournalRenderItem = {
  itemId: 'opener-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    connectorConversation: THREAD,
    blocks: [{ type: 'text', text: 'tidy both folders' }]
  }
}

function rig(initial: AgentJournalRenderItem[] = []) {
  const db = new OrchestrationDb(':memory:')
  const link: ExternalConversationLink = {
    ...THREAD,
    sessionId: SESSION_ID,
    agent: 'claude',
    paneKey: PANE_KEY,
    bot: { kind: 'bot', botId: 'bot-1' },
    place: 'Telegram DM',
    createdAt: 100
  }
  const folder = { id: FOLDER_ID, externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [folder],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
    updateFolderWorkspace: () => {}
  }
  let row: AgentStatusIpcPayload | null = null
  let prompts = initial
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const raised = new Set<(event: PromptRaised) => void>()
  const setRow = (state: 'working' | 'blocked') => {
    row = {
      paneKey: PANE_KEY,
      state,
      prompt: '',
      connectionId: null,
      receivedAt: 1_000,
      stateStartedAt: 1_000,
      structuredHost: 'owned'
    }
    for (const listener of paneListeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
      listener({ paneKey: PANE_KEY } as AgentPaneChange)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the seam calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    publishedWork: () => ({
      working: row?.state === 'working',
      activeTurnOpener: OPENER,
      actionablePrompts: prompts
    }),
    currentWork: async () => ({ actionablePrompts: () => prompts }),
    respondToPrompt: async (_caller: unknown, input: { itemId: string }) => {
      prompts = prompts.filter(({ itemId }) => itemId !== input.itemId)
      return { ok: true as const, value: {} }
    },
    subscribeTurnCompletions: (subscriber: { emit: (event: PromptRaised) => void }) => {
      raised.add(subscriber.emit)
      return () => raised.delete(subscriber.emit)
    },
    journalReads: async () => ({ item: async () => null })
  } as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: SCOPE.workspaceId, sessionId: SESSION_ID, agent: 'claude' }),
      workLinks: async () => []
    }
  }
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => (paneKey === PANE_KEY ? row : null),
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => true
  })
  const events: ConversationEvent[] = []
  seam.watch(host, (event) => {
    if (event.kind !== 'snapshot') {
      events.push(event)
    }
  })
  return {
    seam,
    host,
    setRow,
    setPrompts: (next: AgentJournalRenderItem[]) => {
      prompts = next
    },
    // The chat's feed tells of each prompt it raised (after its attention hold).
    raise: (promptId: string) => {
      for (const emit of raised) {
        emit({
          type: 'prompt',
          prompt: { scope: SCOPE, sessionId: SESSION_ID, promptId, raisedAt: 1_000 }
        })
      }
    },
    shown: () =>
      events.flatMap((event) =>
        event.kind === 'prompt'
          ? [`${event.prompt.promptId}${event.answered ? ' answered' : ''}`]
          : []
      ),
    cleanup: () => {
      seam.dispose('connectors_disabled')
      db.close()
    }
  }
}

let active: ReturnType<typeof rig> | null = null
afterEach(() => {
  vi.restoreAllMocks()
  active?.cleanup()
  active = null
})

describe('two prompts raised at once', () => {
  it('shows the first once, then the second after the first is answered', async () => {
    const r = (active = rig())
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('working')
    r.setPrompts([approval('approval-1'), approval('approval-2')])
    r.setRow('blocked')
    r.raise('approval-1')
    r.raise('approval-2')
    expect(r.shown()).toEqual(['approval-1'])

    expect((await r.seam.answer(r.host, THREAD, 'approval-1', 'allow')).outcome).toBe('accepted')
    r.setRow('blocked')
    expect(r.shown()).toEqual(['approval-1', 'approval-2'])

    expect((await r.seam.answer(r.host, THREAD, 'approval-2', 'allow')).outcome).toBe('accepted')
    r.setRow('working')
    expect(r.shown()).toEqual(['approval-1', 'approval-2'])
  })

  it('tells the first answered in Orca before showing the second', async () => {
    const r = (active = rig())
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('working')
    r.setPrompts([approval('approval-1'), approval('approval-2')])
    r.setRow('blocked')
    r.raise('approval-1')
    r.raise('approval-2')

    r.setPrompts([approval('approval-2')])
    r.setRow('blocked')
    await expect.poll(() => r.shown()).toEqual(['approval-1', 'approval-1 answered', 'approval-2'])
  })

  it('shows a second approval raised after the first was already shown', async () => {
    const r = (active = rig())
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('working')
    r.setPrompts([approval('approval-1')])
    r.setRow('blocked')
    r.raise('approval-1')
    r.setPrompts([approval('approval-1'), approval('approval-2')])
    r.raise('approval-2')
    expect(r.shown()).toEqual(['approval-1'])

    expect((await r.seam.answer(r.host, THREAD, 'approval-1', 'allow')).outcome).toBe('accepted')
    r.setRow('blocked')
    expect(r.shown()).toEqual(['approval-1', 'approval-2'])
  })

  it('shows a prompt still in its attention hold when the watch began', async () => {
    const r = (active = rig([approval('approval-1')]))
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('blocked')
    r.raise('approval-1')
    expect(r.shown()).toEqual(['approval-1'])
  })

  it('tells an answer given in Orca before the next prompt whose hold ended meanwhile', async () => {
    const r = (active = rig())
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('working')
    r.setPrompts([approval('approval-1'), approval('approval-2')])
    r.setRow('blocked')
    r.raise('approval-1')

    r.setPrompts([approval('approval-2')])
    r.setRow('blocked')
    r.raise('approval-2')
    await expect.poll(() => r.shown()).toEqual(['approval-1', 'approval-1 answered', 'approval-2'])
  })

  it('keeps a later prompt in its own attention hold after the first is answered', async () => {
    // The seam reads HOST_CLOCK.now, copied when the watch starts, so it is fixed before the rig.
    vi.spyOn(HOST_CLOCK, 'now').mockReturnValue(FIXED_NOW)
    const r = (active = rig())
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    r.setRow('working')
    r.setPrompts([approval('approval-1')])
    r.setRow('blocked')
    r.raise('approval-1')
    const raisedJustNow = approval('approval-2', FIXED_NOW)
    r.setPrompts([approval('approval-1'), raisedJustNow])

    expect((await r.seam.answer(r.host, THREAD, 'approval-1', 'allow')).outcome).toBe('accepted')
    r.setRow('blocked')
    expect(r.shown()).toEqual(['approval-1'])
    r.raise('approval-2')
    expect(r.shown()).toEqual(['approval-1', 'approval-2'])
  })

  it('shows the next prompt after one shown only by the watch snapshot is answered', async () => {
    const r = (active = rig([approval('approval-1'), approval('approval-2')]))
    await r.seam.send(r.host, THREAD, 'delivery-1', { text: 'tidy both folders' })
    expect(r.shown()).toEqual([])

    expect((await r.seam.answer(r.host, THREAD, 'approval-1', 'allow')).outcome).toBe('accepted')
    r.setRow('blocked')
    expect(r.shown()).toEqual(['approval-2'])
  })
})
