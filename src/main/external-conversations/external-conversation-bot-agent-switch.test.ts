import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { runtimeBotConversations } from '../bots/bot-conversations'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD_HANDLE,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  QUEUED_RIG_CALLER,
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
const TELEGRAM_THREAD: ConversationKey = {
  source: 'telegram',
  externalId: 'tg-bot-1:chat-42:topic-7'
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

async function commitSwitch(
  rig: QueuedMessageTestRig,
  provider: 'claude' | 'codex',
  now: number
): Promise<void> {
  await rig.store.updateRecord(SESSION, {
    kind: 'commit-provider-switch',
    commit: { provider, accountHome: provider === 'codex' ? CODEX_HOME : CLAUDE_HOME, now }
  })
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
    requireStore: () => ({ getSettings: () => ({}) }),
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => db
  } as unknown as OrcaRuntimeService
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
  it('switches an idle thread chat in place with history handoff and updates only link.agent', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const first = await h.rig.workingSend()
    await appendAssistantReply(h.rig, 'Claude audited billing.ts.', 'turn-1')
    await h.rig.settleAccepted(first, 'turn-1')
    const beforeDispatches = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const delivery = await h.seam.send(h.host, SLACK_THREAD, 'delivery-switch-1', {
      text: 'Continue the billing audit'
    })
    expect(delivery).toEqual({ outcome: 'accepted' })

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(beforeDispatches + 1)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })

    const nextCall = h.rig.dispatch.mock.calls[beforeDispatches]!
    expect(nextCall[0].executionOptions?.model).toBe('gpt-6.2-sol')
    expect(dispatchedText(nextCall)).toContain('Claude audited billing.ts.')
    expect(dispatchedText(nextCall)).toContain('Continue the billing audit')
    expect(await listDividers(h.rig)).toHaveLength(1)
    expect(h.link()).toMatchObject({
      source: 'slack',
      externalId: SLACK_THREAD.externalId,
      sessionId: SESSION,
      agent: 'codex',
      title: 'Billing audit thread',
      place: '#eng',
      seenAt: 1_700_000_001_000,
      muted: true,
      mirror: true,
      leaveLine: 4,
      createdAt: 1_700_000_000_000
    })
  })

  it('switches the same thread twice when the bot changes agent again (Claude -> Codex -> Claude)', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    const first = await h.rig.workingSend()
    await appendAssistantReply(h.rig, 'Initial Claude note.', 'turn-1')
    await h.rig.settleAccepted(first, 'turn-1')

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-to-codex', { text: 'First switch to Codex' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-back-to-claude', {
        text: 'Second switch back to Claude'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(3)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(h.link().agent).toBe('claude')
    })
    const thirdCall = h.rig.dispatch.mock.calls[2]!
    expect(thirdCall[0].executionOptions?.model).toBe('claude-opus-4-8')
    expect(dispatchedText(thirdCall)).toContain('Second switch back to Claude')
    expect(h.link().agent).toBe('claude')
    expect(await listDividers(h.rig)).toHaveLength(2)
  })

  it('applies to non-Slack connectors and seam.start on an existing linked thread', async () => {
    const h = await createHarness({ initialAgent: 'claude', key: TELEGRAM_THREAD })
    const first = await h.rig.workingSend()
    await appendAssistantReply(h.rig, 'Claude checked alerts.', 'tg-1')
    await h.rig.settleAccepted(first, 'tg-1')
    const before = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const started = await h.seam.start(h.host, TELEGRAM_THREAD, 'tg-delivery-2', {
      agent: 'claude',
      target: { kind: 'bot', botId: BOT_ID },
      prompt: 'Check alerts again'
    })
    expect(started.initial).toEqual({ outcome: 'accepted' })

    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(before + 1)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    expect(dispatchedText(h.rig.dispatch.mock.calls[before]!)).toContain('Claude checked alerts.')
    expect(dispatchedText(h.rig.dispatch.mock.calls[before]!)).toContain('Check alerts again')
    expect(h.link().agent).toBe('codex')
  })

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

  it('keeps a thread chat switched by hand, both before and after a bot-driven switch', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)

    // 1. Bot-driven switch Claude -> Codex sets link.agent = 'codex'.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-bot-switch', { text: 'Move to Codex' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    // 2. User manually switches the chat back to Claude (record moves off link.agent).
    await h.rig.host.close(SESSION, 'evict')
    await commitSwitch(h.rig, 'claude', 3)
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.link().agent).toBe('codex')

    // Next inbound message must honor the user's hand switch even though the bot is still Codex.
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-after-hand-switch', {
        text: 'Stay on hand-switched agent'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(3))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(dispatchedText(h.rig.dispatch.mock.calls[2]!)).toContain('Stay on hand-switched agent')

    // 3. Hand switch before any bot-driven switch also stays put.
    const prior = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(prior, 'p-1')
    await prior.rig.host.close(SESSION, 'evict')
    await commitSwitch(prior.rig, 'codex', 2)
    expect(
      await prior.seam.send(prior.host, SLACK_THREAD, 'd-prior-hand', {
        text: 'Keep initial manual switch'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(prior.rig.dispatch.mock.calls).toHaveLength(2))
    expect(prior.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(prior.rig)).toHaveLength(0)
  })

  it('does not switch when the bot is switched back to X before the thread receives its next message', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)
    const before = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    h.setBot({ agent: 'claude', launch: undefined })

    const delivery = await h.seam.send(h.host, SLACK_THREAD, 'delivery-switched-back', {
      text: 'Still on Claude'
    })
    expect(delivery).toEqual({ outcome: 'accepted' })

    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(before + 1))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeUndefined()
    expect(await listDividers(h.rig)).toHaveLength(0)
    expect(h.link().agent).toBe('claude')
  })

  it('handles old data with stale link.agent in both directions', async () => {
    // 1. Stale link.agent already says codex while session record is still on claude.
    const staleNew = await createHarness({
      initialAgent: 'claude',
      linkOverrides: { agent: 'codex', agentSwitchFence: undefined }
    })
    const first = await staleNew.rig.workingSend()
    await appendAssistantReply(staleNew.rig, 'Prior Claude context.', 'old-1')
    await staleNew.rig.settleAccepted(first, 'old-1')
    const before = staleNew.rig.dispatch.mock.calls.length

    staleNew.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await staleNew.seam.send(staleNew.host, SLACK_THREAD, 'delivery-stale-new', {
        text: 'Switch despite stale link.agent'
      })
    ).toEqual({ outcome: 'accepted' })

    await eventually(() => {
      expect(staleNew.rig.dispatch.mock.calls).toHaveLength(before + 1)
      expect(staleNew.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    })
    expect(dispatchedText(staleNew.rig.dispatch.mock.calls[before]!)).toContain(
      'Prior Claude context.'
    )
    expect(staleNew.link().agent).toBe('codex')

    // 2. Stale link.agent still says claude while session record and bot are already on codex.
    const staleOld = await createHarness({
      initialAgent: 'codex',
      linkOverrides: { agent: 'claude', agentSwitchFence: undefined },
      botOverrides: { agent: 'codex' }
    })
    const beforeOld = staleOld.rig.dispatch.mock.calls.length
    expect(
      await staleOld.seam.send(staleOld.host, SLACK_THREAD, 'delivery-stale-old', {
        text: 'No switch when already on bot agent'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(staleOld.rig.dispatch.mock.calls).toHaveLength(beforeOld + 1))
    expect(staleOld.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(staleOld.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeUndefined()
  })

  it('does not switch bot-chat (Home / group) links in place', async () => {
    const h = await createHarness({
      initialAgent: 'claude',
      linkOverrides: { bot: { kind: 'bot-chat', botId: BOT_ID } },
      botOverrides: { chatSessionId: SESSION }
    })
    await settleInitialTurn(h, 'home-1')
    const before = h.rig.dispatch.mock.calls.length

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    const delivery = await h.seam.send(h.host, SLACK_THREAD, 'delivery-bot-chat', {
      text: 'Message to bot-chat'
    })
    expect(delivery).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(before + 1))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeUndefined()
  })

  it('keeps following the bot when a queued switch message is deleted on an already bot-switched thread', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)

    // 1. Bot moves thread Claude -> Codex; keep Codex turn running.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-bot-to-codex', { text: 'Start on Codex' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    const codexTurnId = h.rig.dispatch.mock.calls[1]![0].clientMessageId
    const codexFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    expect(h.link()).toMatchObject({ agent: 'codex', agentSwitchFence: codexFence })

    // 2. While Codex is busy, bot switches back to Claude and a message queues, then is deleted.
    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-queued-then-deleted', {
        text: 'Queued switch to delete'
      })
    ).toEqual({ outcome: 'accepted' })
    expect(h.link()).toMatchObject({ agent: 'codex', agentSwitchFence: codexFence })

    const waiting = (await h.rig.journal().queuedMessages.list()).filter(
      (card) => card.state === 'waiting'
    )
    expect(waiting).toHaveLength(1)
    expect((await h.rig.deleteQueued(waiting[0]!.messageId)).ok).toBe(true)

    await h.rig.settleAccepted(codexTurnId, 'turn-2')
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(h.link()).toMatchObject({ agent: 'codex', agentSwitchFence: codexFence })

    // 3. Next inbound message must still switch cleanly to Claude (not read as hand-switched).
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-retry-to-claude', {
        text: 'Follow bot back to Claude'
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

  it('keeps following the bot after a handover switch failure on an already bot-switched thread', async () => {
    let allowClaude = true
    const h = await createHarness({
      initialAgent: 'claude',
      resolveSwitchAccountHome: async (agent) => {
        if (agent === 'codex') {
          return CODEX_HOME
        }
        if (!allowClaude) {
          throw new Error('not signed in')
        }
        return CLAUDE_HOME
      }
    })
    await settleInitialTurn(h)

    // 1. Bot switches Claude -> Codex and commits.
    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-fail-step-1', { text: 'Switch to Codex' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
    })
    const codexFence = h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    // 2. Bot switches Codex -> Claude while Claude account is missing: handover fails.
    allowClaude = false
    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-fail-step-2', { text: 'Will fail handover' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(async () => {
      const returned = (await h.rig.journal().queuedMessages.list()).filter(
        (card) => card.state === 'returned'
      )
      expect(returned).toHaveLength(1)
    })
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(h.link()).toMatchObject({ agent: 'codex', agentSwitchFence: codexFence })

    // 3. Once Claude account returns, the next inbound message switches cleanly to Claude.
    allowClaude = true
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-fail-step-3', { text: 'Retry switch to Claude' })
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

  it('honors a manual switch away and back to the same agent, both before and after a bot switch', async () => {
    // 1. Before any bot switch: Claude -> manual Codex -> manual Claude, then bot switches to Codex.
    const prior = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(prior, 'p-1')
    await prior.rig.host.close(SESSION, 'evict')
    await commitSwitch(prior.rig, 'codex', 2)
    await commitSwitch(prior.rig, 'claude', 3)
    expect(prior.rig.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(prior.link().agent).toBe('claude')

    prior.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await prior.seam.send(prior.host, SLACK_THREAD, 'd-manual-roundtrip-1', {
        text: 'Respect manual round-trip before bot switch'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(prior.rig.dispatch.mock.calls).toHaveLength(2))
    expect(prior.rig.store.getRecord(SESSION)?.provider).toBe('claude')

    // 2. After a bot switch Claude -> Codex: manual Codex -> Claude -> Codex, then bot switches to Claude.
    const after = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(after, 'a-1')
    after.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await after.seam.send(after.host, SLACK_THREAD, 'd-bot-first', { text: 'Bot moves to Codex' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(after.rig.dispatch.mock.calls).toHaveLength(2)
      expect(after.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(after.link().agent).toBe('codex')
    })
    await after.rig.settleAccepted(after.rig.dispatch.mock.calls[1]![0].clientMessageId, 'a-2')

    await after.rig.host.close(SESSION, 'evict')
    await commitSwitch(after.rig, 'claude', 4)
    await commitSwitch(after.rig, 'codex', 5)
    expect(after.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(after.link().agent).toBe('codex')

    after.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await after.seam.send(after.host, SLACK_THREAD, 'd-manual-roundtrip-2', {
        text: 'Respect manual round-trip after bot switch'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(after.rig.dispatch.mock.calls).toHaveLength(3))
    expect(after.rig.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('fires onLinked when a committed switch updates link.agent while lastTurn is already conversation', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-first-conv', { text: 'Initial connector turn' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(1))
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[0]![0].clientMessageId, 'turn-1')
    expect(h.link().lastTurn).toBe('conversation')
    h.onLinked.mockClear()

    h.setBot({ agent: 'codex', launch: { model: 'gpt-6.2-sol' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-notify-agent', { text: 'Notify thread view' })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.link().agent).toBe('codex')
      expect(h.onLinked).toHaveBeenCalledTimes(1)
    })
  })

  it('follows the bot on old links switched before agentSwitchFence existed', async () => {
    const h = await createHarness({
      initialAgent: 'claude',
      linkOverrides: { agent: 'codex', agentSwitchFence: undefined }
    })
    await settleInitialTurn(h)
    await h.rig.host.close(SESSION, 'evict')
    await commitSwitch(h.rig, 'codex', 2)
    expect(h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence).toBeDefined()
    expect(h.link().agentSwitchFence).toBeUndefined()

    h.setBot({ agent: 'claude', launch: { model: 'claude-opus-4-8' } })
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-legacy-bot-switched', {
        text: 'Follow bot from legacy link'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('claude')
      expect(h.link()).toMatchObject({
        agent: 'claude',
        agentSwitchFence: h.rig.store.getRecord(SESSION)?.providerSwitchedAtFence
      })
    })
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

  it('keeps an owner-staged agent pick carried by a thread message instead of switching back to the bot agent', async () => {
    const h = await createHarness({ initialAgent: 'claude' })
    await settleInitialTurn(h)

    // Owner picks Codex in the thread chat composer without typing a message.
    const targetSelection = { agent: 'codex' as const }
    const fence = h.rig.store.getConversation(SESSION)!.currentFence
    const staged = await h.rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
      envelope: {
        ...h.rig.envelope(
          { targetSelection },
          'agentSession.setTargetSelection',
          hostTestOperationId()
        ),
        expectedRuntimeFence: fence
      },
      targetSelection
    })
    expect(staged).toMatchObject({ ok: true, value: { stagedTargetSelection: targetSelection } })

    // Next Slack message carries the owner's staged Codex pick.
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-carry-staged-pick', {
        text: 'First Slack message after manual pick'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => {
      expect(h.rig.dispatch.mock.calls).toHaveLength(2)
      expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(h.rig.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
    })
    expect(h.link()).toMatchObject({ agent: 'claude', agentSwitchFence: 0 })
    await h.rig.settleAccepted(h.rig.dispatch.mock.calls[1]![0].clientMessageId, 'turn-2')

    // Following Slack message must stay on Codex (must not switch back to the bot's Claude).
    expect(
      await h.seam.send(h.host, SLACK_THREAD, 'd-keep-staged-pick', {
        text: 'Second Slack message must keep Codex'
      })
    ).toEqual({ outcome: 'accepted' })
    await eventually(() => expect(h.rig.dispatch.mock.calls).toHaveLength(3))
    expect(h.rig.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(h.link()).toMatchObject({ agent: 'claude', agentSwitchFence: 0 })
  })
})
