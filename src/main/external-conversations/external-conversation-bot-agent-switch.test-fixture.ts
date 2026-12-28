import { expect, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { runtimeBotConversations } from '../bots/chats/bot-conversations'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD_HANDLE,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AskerImages } from './connector-asker-images'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost, UnlinkedConversation } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'

export const FOLDER_ID = 'bot-home-alpha'
export const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
export const BOT_ID = 'bot-alpha'
export const SLACK_THREAD: ConversationKey = {
  source: 'slack',
  externalId: 'T_TEST:C_TEST:1700000000.000100:U_BOT'
}
export const CLAUDE_HOME = {
  variable: 'CLAUDE_CONFIG_DIR',
  path: '/private-fixture/claude'
} as const
export const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

export function makeBot(overrides: Partial<Bot> = {}): Bot {
  return makeTestBot({
    id: BOT_ID,
    name: 'Alpha',
    agent: 'claude',
    folderWorkspaceId: FOLDER_ID,
    chatSessionId: 'home-chat-alpha',
    ...overrides
  })
}

export function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

export async function appendAssistantReply(
  rig: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD_HANDLE, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await rig.host.flushStreamedEvents(SESSION)
}

export async function settleInitialTurn(h: Harness, turnId = 'turn-1'): Promise<void> {
  const first = await h.rig.workingSend()
  await h.rig.settleAccepted(first, turnId)
}

export async function listDividers(rig: QueuedMessageTestRig) {
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

export async function journalUserTexts(rig: QueuedMessageTestRig): Promise<string[]> {
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  expect(page.ok).toBe(true)
  if (!page.ok) {
    return []
  }
  return page.page.items.flatMap((item) =>
    item.body.kind === 'message' && item.body.role === 'user'
      ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

export async function attachClaudeTab(
  rig: QueuedMessageTestRig,
  sessionId: string,
  threadId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f99'
): Promise<void> {
  expect(
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        provider: 'claude',
        agent: 'claude',
        accountHome: CLAUDE_HOME,
        providerHandle: { kind: 'claude', sessionId: threadId, leafUuid: null },
        location: {
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          wslDistro: null,
          workspaceId: WORKTREE_ID,
          workspaceKind: 'folder'
        },
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
  ).toMatchObject({ ok: true })
}

export type PublishTabInput = {
  person: string
  workspaceId: string
  sessionId: string
  agent: string
  activate: boolean
  workspaceAuthority?: {
    writerFence?: Int32Array
    check: () => void
    current: () => boolean
    committed: () => void
    saving: () => void
  }
}

export type Harness = {
  rig: QueuedMessageTestRig
  db: OrchestrationDb
  linkStore: ExternalConversationLinkStore
  setChatHost: (next: QueuedMessageTestRig['host'] | null) => void
  readonly seam: ExternalConversationSeam
  replaceSeam: () => { seam: ExternalConversationSeam; onLinked: ReturnType<typeof vi.fn> }
  host: ExternalConversationHost
  bot: () => Bot
  setBot: (next: Partial<Bot>) => void
  link: () => ExternalConversationLink | undefined
  allLinks: () => readonly ExternalConversationLink[]
  readonly onLinked: ReturnType<typeof vi.fn>
  dispose: () => Promise<void>
}

export async function createAgentSwitchHarness(
  cleanups: (() => Promise<void>)[],
  options: {
    initialAgent?: 'claude' | 'codex'
    key?: ConversationKey
    linkOverrides?: Partial<ExternalConversationLink>
    botOverrides?: Partial<Bot>
    beforeChatEnsure?: () => Promise<void>
    askerImages?: AskerImages
    openSessionId?: () => string
    onFolderRead?: () => void
    freesGoneChats?: () => boolean
    onUnlinked?: (dropped: UnlinkedConversation) => void
    resolveSwitchAccountHome?: (agent: string) => Promise<typeof CLAUDE_HOME | typeof CODEX_HOME>
    publishTab?: (input: PublishTabInput) => Promise<void>
    getExistingOrchestrationDb?: (db: OrchestrationDb) => OrchestrationDb
  } = {}
): Promise<Harness> {
  const initialAgent = options.initialAgent ?? 'claude'
  const key = options.key ?? SLACK_THREAD
  let bot = makeBot({ agent: initialAgent, ...options.botOverrides })
  const initialLink: ExternalConversationLink = {
    ...key,
    sessionId: SESSION,
    agent: initialAgent,
    agentSwitchFence: 0,
    paneKey: chatPaneKey(SESSION),
    bot: { kind: 'bot', botId: BOT_ID },
    title: 'Billing audit thread',
    place: '#eng',
    seenAt: 1_700_000_001_000,
    muted: true,
    mirror: true,
    leaveLine: 4,
    createdAt: 1_700_000_000_000,
    ...options.linkOverrides
  }
  if (initialLink.agentSwitchFence === undefined) {
    delete initialLink.agentSwitchFence
  }
  let folderRecord: { id: string; externalConversations?: ExternalConversationLink[] } = {
    id: FOLDER_ID,
    externalConversations: [initialLink]
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => {
      options.onFolderRead?.()
      return [folderRecord]
    },
    getFolderWorkspace: (id) => {
      options.onFolderRead?.()
      return id === FOLDER_ID ? folderRecord : undefined
    },
    updateFolderWorkspace: (id, patch) => {
      if (id === FOLDER_ID) {
        folderRecord = { ...folderRecord, ...patch }
      }
    }
  }
  const db = new OrchestrationDb(':memory:')
  let chat: ConversationChat | null = null
  const makeSeam = () => {
    const onLinked = vi.fn()
    const instance = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      ...(options.askerImages ? { askerImages: options.askerImages } : {}),
      ...(options.freesGoneChats ? { freesGoneChats: options.freesGoneChats } : {}),
      ...(options.onUnlinked ? { onUnlinked: options.onUnlinked } : {}),
      onLinked,
      chatHost: () => chat
    })
    return { seam: instance, onLinked }
  }
  let active = makeSeam()
  const rig = await createQueuedMessageTestRig({
    ...(initialAgent === 'claude' ? { agent: 'claude' as const } : {}),
    restartable: true,
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: WORKTREE_ID,
      workspaceKind: 'folder'
    },
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome:
        options.resolveSwitchAccountHome ??
        (async (agent) => (agent === 'codex' ? CODEX_HOME : CLAUDE_HOME)),
      onMessageAdmitted: (message) => active.seam.messageAdmitted(message)
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
  chat = rig.host as unknown as ConversationChat
  const chatHost: ConversationChatHost = {
    current: () => chat,
    ensure: async () => {
      await options.beforeChatEnsure?.()
      return chat
    },
    onChanged: () => () => {}
  }
  // Drive the real runtimeBotConversations wiring (including botEffectiveLaunchOptions).
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeBotConversations reads only bots, botWork, requireStore, and home session lookup for bot-chat.
  const runtimeStub = {
    bots: {
      enabled: () => true,
      list: () => [bot],
      setHome: async () => bot
    },
    botWork: { pullRequests: async () => [] },
    requireStore: () => ({ ...store, getSettings: () => ({}) }),
    ensureStructuredAgentSessionHost: async () => {},
    getExistingOrchestrationDb: () =>
      options.getExistingOrchestrationDb ? options.getExistingOrchestrationDb(db) : db,
    getOrchestrationDb: () => db,
    ...(options.publishTab
      ? {
          parts: {
            chats: {
              chatTabPersonOf: () => 'owner' as const,
              chatTabPeople: () => ['owner' as const],
              publishStructuredAgentSessionTab: options.publishTab
            }
          }
        }
      : {})
  } as unknown as OrcaRuntimeService
  if (options.publishTab) {
    setStructuredAgentSessionHost(rig.host)
  }
  const bots = runtimeBotConversations(runtimeStub)
  const host: ExternalConversationHost = {
    chat: chatHost,
    bots: {
      ...bots,
      open: async (target) => ({
        worktreeId: WORKTREE_ID,
        sessionId:
          target.kind === 'bot-chat'
            ? (bot.chatSessionId ?? SESSION)
            : (options.openSessionId?.() ?? SESSION),
        agent: bot.agent
      })
    }
  }
  const dispose = async () => {
    if (options.publishTab) {
      setStructuredAgentSessionHost(null)
    }
    active.seam.dispose('connectors_disabled')
    await rig.dispose()
    db.close()
  }
  cleanups.push(dispose)
  const setChatHost = (next: QueuedMessageTestRig['host'] | null) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
    chat = next as unknown as ConversationChat | null
    if (options.publishTab) {
      setStructuredAgentSessionHost(next)
    }
  }
  return {
    rig,
    db,
    linkStore: store,
    setChatHost,
    get seam() {
      return active.seam
    },
    replaceSeam: () => {
      active.seam.dispose('connectors_disabled')
      active = makeSeam()
      return active
    },
    host,
    bot: () => bot,
    setBot: (next) => {
      bot = { ...bot, ...next }
    },
    link: () => folderRecord.externalConversations?.[0],
    allLinks: () => folderRecord.externalConversations ?? [],
    get onLinked() {
      return active.onLinked
    },
    dispose
  }
}
