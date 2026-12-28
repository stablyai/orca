import { afterEach, describe, expect, it, vi } from 'vitest'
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
  HOST_TEST_THREAD as THREAD_HANDLE
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-link-index'
import { ExternalConversationSeam } from './external-conversation-seam'
import type { ConversationKey } from './external-conversation-types'

const FOLDER_ID = 'bot-home-alpha'
const WORKTREE_ID = folderWorkspaceKey(FOLDER_ID)
const BOT_ID = 'bot-alpha'
const SLACK_THREAD: ConversationKey = {
  source: 'slack',
  externalId: 'T_TEST:C_TEST:1700000000.000100:U_BOT'
}
const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return makeTestBot({
    id: BOT_ID,
    name: 'Alpha',
    agent: 'claude',
    folderWorkspaceId: FOLDER_ID,
    chatSessionId: 'home-chat-alpha',
    ...overrides
  })
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

async function appendAssistantReply(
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

async function settleInitialTurn(h: Harness, turnId = 'turn-1'): Promise<void> {
  const first = await h.rig.workingSend()
  await h.rig.settleAccepted(first, turnId)
}

async function listDividers(rig: QueuedMessageTestRig) {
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

type Harness = {
  rig: QueuedMessageTestRig
  readonly seam: ExternalConversationSeam
  replaceSeam: () => { seam: ExternalConversationSeam; onLinked: ReturnType<typeof vi.fn> }
  host: ExternalConversationHost
  bot: () => Bot
  setBot: (next: Partial<Bot>) => void
  link: () => ExternalConversationLink
  readonly onLinked: ReturnType<typeof vi.fn>
  dispose: () => Promise<void>
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function createHarness(
  options: {
    initialAgent?: 'claude' | 'codex'
    key?: ConversationKey
    linkOverrides?: Partial<ExternalConversationLink>
    botOverrides?: Partial<Bot>
    beforeChatEnsure?: () => Promise<void>
    resolveSwitchAccountHome?: (agent: string) => Promise<typeof CLAUDE_HOME | typeof CODEX_HOME>
    publishTab?: (input: {
      person: string
      workspaceId: string
      sessionId: string
      agent: string
      activate: boolean
    }) => Promise<void>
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
    getFolderWorkspaces: () => [folderRecord],
    getFolderWorkspace: (id) => (id === FOLDER_ID ? folderRecord : undefined),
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
    getExistingOrchestrationDb: () => db,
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
        sessionId: target.kind === 'bot-chat' ? (bot.chatSessionId ?? SESSION) : SESSION,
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
  return {
    rig,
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
    link: () => folderRecord.externalConversations![0]!,
    get onLinked() {
      return active.onLinked
    },
    dispose
  }
}

describe('connector thread agent switch on next inbound message', () => {
  it('lets a busy thread finish its running turn on X, then runs the next turn on Y without losing or duplicating messages', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const running = await h.rig.workingSend()
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const delivery = await h.seam.send(h.host, SLACK_THREAD, 'delivery-while-busy', {
      text: 'Next turn on Codex'
    })
    expect(delivery).toEqual({ outcome: 'accepted' })

    // Still running on Claude; the inbound message waits rather than steering into Claude.
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.link().agent).toBe('claude')

    await appendAssistantReply(h.rig, 'Finished Claude turn cleanly.', 'turn-1')
    await h.rig.settleAccepted(running, 'turn-1')

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    const codexCall = h.rig.dispatch.mock.calls[1]!
    expect(codexCall[0].executionOptions?.model).toBe('gpt-6.2-sol')
    expect(dispatchedText(codexCall)).toContain('Finished Claude turn cleanly.')
    expect(dispatchedText(codexCall)).toContain('Next turn on Codex')
    expect(h.link().agent).toBe('codex')

    await h.rig.settleAccepted(codexCall[0].clientMessageId, 'turn-2')
    expect(h.rig.dispatch.mock.calls).toHaveLength(2)
  })

  it('handles two concurrent inbound messages with one switch, one divider, and no duplicates', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const first = await h.rig.workingSend()
    await appendAssistantReply(h.rig, 'Prior Claude summary.', 'turn-1')
    await h.rig.settleAccepted(first, 'turn-1')

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const [d1, d2] = await Promise.all([
      h.seam.send(h.host, SLACK_THREAD, 'd-concurrent-1', { text: 'First concurrent ask' }),
      h.seam.send(h.host, SLACK_THREAD, 'd-concurrent-2', { text: 'Second concurrent ask' })
    ])
    expect(d1).toEqual({ outcome: 'accepted' })
    expect(d2).toEqual({ outcome: 'accepted' })

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    })
    const firstCodex = h.rig.dispatch.mock.calls[1]!
    expect(dispatchedText(firstCodex)).toContain('Prior Claude summary.')
    expect(dispatchedText(firstCodex)).toContain('First concurrent ask')
    await h.rig.settleAccepted(firstCodex[0].clientMessageId, 'turn-2')

    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(3))
    const secondCodex = h.rig.dispatch.mock.calls[2]!
    expect(dispatchedText(secondCodex)).toContain('Second concurrent ask')
    expect(await listDividers(h.rig)).toHaveLength(1)
    expect(h.link().agent).toBe('codex')
  })

  it('reads the bot agent after delivery awaits so a mid-delivery switch-back does not switch', async () => {
    let switchBackDuringEnsure: (() => void) | undefined
    const h = await createHarness({
      initialAgent: 'claude',
      beforeChatEnsure: async () => {
        switchBackDuringEnsure?.()
      }
    })
    await settleInitialTurn(h)
    const before = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    switchBackDuringEnsure = () => h.setBot({ agent: 'claude', launch: undefined })

    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-stale-read', { text: 'Stay on Claude' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(before + 1))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeUndefined()
    expect(await listDividers(h.rig)).toHaveLength(0)
    expect(h.link().agent).toBe('claude')
  })

  it('marks link.agent and keeps following after a seam restart between accept and handover', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const running = await h.rig.workingSend()
    expect(h.rig.dispatch.mock.calls).toHaveLength(1)

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-queued-before-restart', {
        text: 'Switch after seam restart'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(h.link().agent).toBe('claude')

    // Simulate a restart / connector toggle: dispose the old seam and install a fresh one.
    const nextSeam = h.replaceSeam()

    await appendAssistantReply(h.rig, 'Finished Claude turn before handover.', 'turn-1')
    await h.rig.settleAccepted(running, 'turn-1')

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link()).toMatchObject({
        agent: 'codex',
        agentSwitchFence: h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
      })
      expect(nextSeam.onLinked).toHaveBeenCalledTimes(1)
    })
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    // A later bot change must keep following the bot on the new seam.
    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-after-restart-switch', {
        text: 'Follow bot back to Claude after restart'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(3)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(h.link()).toMatchObject({
        agent: 'claude',
        agentSwitchFence: h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
      })
    })
  })

  it('keeps intentionally backgrounded threads backgrounded, respects mid-delivery closes, and preserves accepted receipts if tab publication throws', async () => {
    const published: { sessionId: string; activate: boolean }[] = []
    let failNextPublish = false
    const h = await createHarness({
      initialAgent: 'claude',
      publishTab: async (input) => {
        if (failNextPublish) {
          throw new Error('tab_publish_failed')
        }
        published.push({ sessionId: input.sessionId, activate: input.activate })
        await h.rig.host.tabs.setSessionTabVisibility(input.sessionId, true)
      }
    })
    await settleInitialTurn(h)

    // 1) Intentionally backgrounded thread stays backgrounded on inbound delivery.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false, undefined, { background: true })
    await h.rig.store.backfillBackgroundSessions(() => false)
    expect(h.rig.store.isSessionInBackground(SESSION)).toBe(true)
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-bg-stays-bg', { text: 'Stay in background' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(2))
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-bg')
    expect(published).toEqual([])
    expect(h.rig.store.isSessionInBackground(SESSION)).toBe(true)

    // 2) Explicitly closed owner thread: publication failure preserves accepted delivery and receipt without retry.
    await h.rig.host.tabs.setSessionTabVisibility(SESSION, false)
    expect(h.rig.store.isSessionExplicitlyClosed(SESSION)).toBe(true)
    failNextPublish = true
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-closed-publish-fails', {
        text: 'Publish fails after accept'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(3))
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[2]![0].clientMessageId, 'turn-fail-pub')
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-closed-publish-fails', {
        text: 'Publish fails after accept'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(h.rig.dispatch.mock.calls).toHaveLength(3)
    expect(published).toEqual([])

    // 3) Explicitly closed owner thread republishes once without taking focus on accepted delivery.
    failNextPublish = false
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-closed-reopens', { text: 'Reopen closed tab' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(4))
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[3]![0].clientMessageId, 'turn-reopen')
    expect(published).toEqual([{ sessionId: SESSION, activate: false }])
    expect(h.rig.store.isSessionTabVisible(SESSION)).toBe(true)
  })
})
