import { afterEach, describe, expect, it } from 'vitest'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionLocation } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type {
  ConversationEvent,
  ConversationSnapshot,
  ConversationWatchListener
} from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { asLocalBridge, WatchAudiences } from './external-conversation-watch-audiences'
import { ExternalConversationSeam } from './external-conversation-seam'

const SESSION_ID = 'audience-chat-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'audience-home-1'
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

// Mail from a worker the conversation never asked for woke the chat: a turn its DM didn't start.
const MAIL_OPENER: AgentJournalRenderItem = {
  itemId: 'mail-1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Handoff from a worker' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'agent:layout-owner', terminalHandle: null, orcaSessionId: null },
          name: 'Layout owner',
          relation: 'none'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: `agent:${SESSION_ID}`,
        dispatchId: null,
        messages: [{ messageId: 'msg-1', runId: 'run-1', from: 'agent:layout-owner' }]
      }
    }
  }
}

const APPROVAL: AgentJournalRenderItem = {
  itemId: 'approval-1',
  revision: 1,
  sequence: 2,
  observedAt: 2,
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

// pendingAtStart: the turn runs with its approval pending before any watch begins.
function rig(pendingAtStart = false) {
  const db = new OrchestrationDb(':memory:')
  const link: ExternalConversationLink = {
    source: 'telegram',
    externalId: '900001:dm',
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
  let pending = pendingAtStart
  const row: AgentStatusIpcPayload = {
    paneKey: PANE_KEY,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: 7_000,
    stateStartedAt: 7_000,
    structuredHost: 'owned'
  }
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const raised = new Set<(event: PromptRaised) => void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat host implements only what the seam calls.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    publishedWork: () => ({
      working: pending,
      activeTurnOpener: MAIL_OPENER,
      actionablePrompts: pending ? [APPROVAL] : []
    }),
    subscribeTurnCompletions: (subscriber: { emit: (event: PromptRaised) => void }) => {
      raised.add(subscriber.emit)
      return () => raised.delete(subscriber.emit)
    }
  } as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    bots: {
      refusal: () => null,
      open: async () => ({ worktreeId: SCOPE.workspaceId, sessionId: SESSION_ID, agent: 'claude' }),
      workLinks: async () => []
    }
  }
  // No Orca Cloud connection: nothing says the cloud routes prompts by who raised them.
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => db),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey) => (paneKey === PANE_KEY && pending ? row : null),
    onAgentPaneChange: (listener) => {
      paneListeners.add(listener)
      return () => paneListeners.delete(listener)
    },
    promptsAudience: () => false
  })
  return {
    watch: (localBridge: boolean) => {
      const events: ConversationEvent[] = []
      const listener: ConversationWatchListener = (event) => {
        if (event.kind !== 'snapshot') {
          events.push(event)
        }
      }
      seam.watch(localBridge ? asLocalBridge(host) : host, listener)
      return events
    },
    seam,
    host,
    raiseApproval: () => {
      pending = true
      for (const listener of paneListeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ConversationEvents reads only paneKey.
        listener({ paneKey: PANE_KEY } as AgentPaneChange)
      }
      for (const emit of raised) {
        emit({
          type: 'prompt',
          prompt: {
            scope: SCOPE,
            sessionId: SESSION_ID,
            promptId: APPROVAL.itemId,
            raisedAt: 7_000
          }
        })
      }
    },
    cleanup: () => {
      seam.dispose('connectors_disabled')
      db.close()
    }
  }
}

let active: ReturnType<typeof rig> | null = null
afterEach(() => {
  active?.cleanup()
  active = null
})

describe('prompts of a worker-woken turn with no Orca Cloud connection', () => {
  it('reach a local bridge watch', () => {
    const r = (active = rig())
    const events = r.watch(true)
    r.raiseApproval()
    expect(events).toEqual([
      expect.objectContaining({ kind: 'turn-started', adopted: true }),
      expect.objectContaining({
        kind: 'prompt',
        prompt: expect.objectContaining({ promptId: 'approval-1', raisedBy: 'orca' })
      })
    ])
  })

  it('stay unsent to a cloud watch whose hello lacks prompts.audience', () => {
    const r = (active = rig())
    const events = r.watch(false)
    r.raiseApproval()
    expect(events).toEqual([])
  })

  it('stay unsent to a cloud watch without prompts.audience while a local bridge watches', () => {
    const r = (active = rig())
    const local = r.watch(true)
    const cloud = r.watch(false)
    r.raiseApproval()
    expect(local.map((event) => event.kind)).toEqual(['turn-started', 'prompt'])
    expect(cloud).toEqual([])
  })

  it('stop counting a local bridge watch once the account is reset, though it never released', () => {
    const audiences = new WatchAudiences(() => false)
    audiences.watch(
      asLocalBridge({}),
      () => {},
      () => () => {}
    )
    expect(audiences.any()).toBe(true)
    audiences.reset(null)
    expect(audiences.any()).toBe(false)
  })

  it('give a cloud watch without prompts.audience no state of a turn shown only for its prompt', () => {
    const r = (active = rig())
    r.watch(true)
    r.raiseApproval()
    const snapshots: ConversationSnapshot[] = []
    r.seam.watch(r.host, (event) => {
      if (event.kind === 'snapshot') {
        snapshots.push(event)
      }
    })
    expect(snapshots[0]?.conversations).toEqual([
      expect.objectContaining({ working: false, turnId: null, prompt: null })
    ])
  })

  it('reach a local bridge that starts watching while the approval is already pending, once', () => {
    const r = (active = rig(true))
    const events = r.watch(true)
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'prompt',
        prompt: expect.objectContaining({ promptId: 'approval-1' })
      })
    ])
    r.raiseApproval()
    expect(events.map((event) => event.kind)).toEqual(['prompt'])
  })
})
