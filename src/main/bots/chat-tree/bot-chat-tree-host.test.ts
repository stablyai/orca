import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { botChatEffectiveLive } from '../../../shared/bots/chat-tree/bot-chat-live'
import { chatRunningCount } from '../../../shared/bots/chat-tree/bot-chat-tree'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { makeTestBot } from '../core/bot.test-fixture'
import { BotItemsStore } from '../items/bot-items-store'
import { readBotChatTree, type BotChatTreeHost } from './bot-chat-tree-host'
import { handedWorker, ITEMS_READ_RETRY_WAKE_MS } from './bot-chat-tree-overlay'

const CHAT = testOrcaSessionId('parent-chat')
const OTHER_CHAT = testOrcaSessionId('other-chat')

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
  vi.restoreAllMocks()
})

function makeChat(
  sessionId: typeof CHAT,
  home: string,
  title: string
): AgentSessionConversationView {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    conversationName: title,
    lastTurn: { prompt: 'Check', reply: 'Working', at: 100, state: 'settled' },
    location: { ...base.location, workspaceId: home }
  })
}

describe('readBotChatTree itemNeedsYou and handedWorker invariants', () => {
  it('marks itemNeedsYou while unsnoozed, advertises host-relative wakeInMs, and clears on working or done', async () => {
    const orchestration = new OrchestrationDb(':memory:')
    db = orchestration
    const items = BotItemsStore.open(':memory:')
    try {
      const bot = makeTestBot()
      const home = folderWorkspaceKey(bot.folderWorkspaceId)
      const records = new Map<string, AgentSessionConversationView>([
        [CHAT, makeChat(CHAT, home, 'Release checklist')],
        [OTHER_CHAT, makeChat(OTHER_CHAT, home, 'Unrelated chat')]
      ])
      let now = 1_000
      const host: BotChatTreeHost = {
        bots: () => [bot],
        externalConversations: () => [],
        chatTabs: async () => [],
        statusRows: () => [],
        automations: () => [],
        automationRuns: () => new Map(),
        recordedWorkers: async () => [],
        sessionRecords: async () => ({
          getRecord: (id) => records.get(id) ?? null,
          listRecords: () => [...records.values()]
        }),
        db: () => orchestration,
        dispatchWorkers: async () => [],
        backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
        now: () => now,
        needsYouItems: async (botId) => items.needsYouChatState(botId, now)
      }

      const actor = { kind: 'bot', botId: bot.id, chatId: CHAT } as const
      const { uid } = items.add(
        {
          ownerBotId: bot.id,
          chatId: CHAT,
          source: { kind: 'chat', title: 'Release checklist' },
          title: 'Confirm rollout window',
          status: 'working',
          links: []
        },
        actor,
        now
      )
      const otherActor = { kind: 'bot', botId: bot.id, chatId: OTHER_CHAT } as const
      const { uid: laterUid } = items.add(
        {
          ownerBotId: bot.id,
          chatId: OTHER_CHAT,
          source: { kind: 'chat', title: 'Unrelated chat' },
          title: 'Follow-up check',
          status: 'working',
          links: []
        },
        otherActor,
        now
      )
      const laterAsked = items.set(
        laterUid,
        { status: 'needs_you', comment: 'Follow up?' },
        otherActor,
        now
      )
      items.ownerSnooze(
        { items: [{ uid: laterUid, othersLastEventId: laterAsked.eventId! }], until: now + 90_000 },
        { kind: 'owner' },
        now
      )

      const readTree = () => readBotChatTree(host, { botId: bot.id })
      const itemNeedsYouOf = async (chatId: string) =>
        (await readTree()).chats.find((c) => c.chatId === chatId)?.itemNeedsYou

      const initial = await readTree()
      expect(initial.chats.find((c) => c.chatId === CHAT)?.itemNeedsYou).toBeUndefined()
      expect(initial.chats.find((c) => c.chatId === OTHER_CHAT)?.itemNeedsYou).toBeUndefined()
      expect(initial.itemNeedsYouWakeAt).toBe(91_000)
      expect(initial.itemNeedsYouWakeInMs).toBe(90_000)

      now += 10
      const asked = items.set(uid, { status: 'needs_you', comment: 'Ship tonight?' }, actor, now)
      expect(await itemNeedsYouOf(CHAT)).toBe(true)
      expect(await itemNeedsYouOf(OTHER_CHAT)).toBeUndefined()

      // Snoozed earlier than otherChat's snooze: earliest wakeAt and host-relative wakeInMs win.
      const wakeAt = now + 60_000
      items.ownerSnooze(
        { items: [{ uid, othersLastEventId: asked.eventId! }], until: wakeAt },
        { kind: 'owner' },
        now + 1
      )
      const snoozed = await readTree()
      expect(snoozed.chats.find((c) => c.chatId === CHAT)?.itemNeedsYou).toBeUndefined()
      expect(snoozed.itemNeedsYouWakeAt).toBe(wakeAt)
      expect(snoozed.itemNeedsYouWakeInMs).toBe(60_000)

      now = wakeAt
      const woken = await readTree()
      expect(woken.chats.find((c) => c.chatId === CHAT)?.itemNeedsYou).toBe(true)
      expect(woken.itemNeedsYouWakeAt).toBe(91_000)
      expect(woken.itemNeedsYouWakeInMs).toBe(91_000 - wakeAt)

      items.close(laterUid, 'done', 'Handled', otherActor, undefined, now)
      const afterCloseOther = await readTree()
      expect(afterCloseOther.itemNeedsYouWakeAt).toBeUndefined()
      expect(afterCloseOther.itemNeedsYouWakeInMs).toBeUndefined()

      now += 10
      items.set(uid, { status: 'working' }, actor, now)
      expect(await itemNeedsYouOf(CHAT)).toBeUndefined()

      now += 10
      items.set(uid, { status: 'needs_you', comment: 'Ready to tag?' }, actor, now)
      expect(await itemNeedsYouOf(CHAT)).toBe(true)
      now += 10
      items.close(uid, 'done', 'Tagged and verified', actor, undefined, now)
      expect(await itemNeedsYouOf(CHAT)).toBeUndefined()
    } finally {
      items.dispose()
    }
  })

  it('keeps chat tree available and returns a retry wake when needsYouItems rejects, then recovers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const orchestration = new OrchestrationDb(':memory:')
    db = orchestration
    const bot = makeTestBot()
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const records = new Map<string, AgentSessionConversationView>([
      [CHAT, makeChat(CHAT, home, 'Release checklist')]
    ])
    let now = 1_000
    let fail = false
    let awake = false

    const host: BotChatTreeHost = {
      bots: () => [bot],
      externalConversations: () => [],
      chatTabs: async () => [],
      statusRows: () => [],
      automations: () => [],
      automationRuns: () => new Map(),
      recordedWorkers: async () => [],
      sessionRecords: async () => ({
        getRecord: (id) => records.get(id) ?? null,
        listRecords: () => [...records.values()]
      }),
      db: () => orchestration,
      dispatchWorkers: async () => [],
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      now: () => now,
      needsYouItems: async () => {
        if (fail) {
          throw new Error('sqlite busy')
        }
        return awake
          ? { chatIds: [CHAT] }
          : { chatIds: [], nextWakeAt: 10_000, nextWakeInMs: 10_000 - now }
      }
    }

    // Initial successful read caches upcoming wakeAt = 10_000.
    const first = await readBotChatTree(host, { botId: bot.id })
    expect(first.itemNeedsYouWakeAt).toBe(10_000)
    expect(first.itemNeedsYouWakeInMs).toBe(9_000)

    // Failure while previous wakeAt is still 2_000 ms in the future preserves prevWake and caps delay.
    now = 8_000
    fail = true
    const failedBeforeExpiry = await readBotChatTree(host, { botId: bot.id })
    expect(failedBeforeExpiry.chats.some((c) => c.chatId === CHAT)).toBe(true)
    expect(failedBeforeExpiry.itemNeedsYouWakeAt).toBe(10_000)
    expect(failedBeforeExpiry.itemNeedsYouWakeInMs).toBe(2_000)

    // Failure right at snooze expiry still emits a short retry wake instead of dropping wakeAt.
    now = 10_050
    const failedAtExpiry = await readBotChatTree(host, { botId: bot.id })
    expect(failedAtExpiry.chats.some((c) => c.chatId === CHAT)).toBe(true)
    expect(failedAtExpiry.itemNeedsYouWakeAt).toBe(now + ITEMS_READ_RETRY_WAKE_MS)
    expect(failedAtExpiry.itemNeedsYouWakeInMs).toBe(ITEMS_READ_RETRY_WAKE_MS)

    // Recovery delivers itemNeedsYou and clears wake hints.
    fail = false
    awake = true
    now += ITEMS_READ_RETRY_WAKE_MS
    const recovered = await readBotChatTree(host, { botId: bot.id })
    expect(recovered.chats.find((c) => c.chatId === CHAT)?.itemNeedsYou).toBe(true)
    expect(recovered.itemNeedsYouWakeAt).toBeUndefined()
    expect(recovered.itemNeedsYouWakeInMs).toBeUndefined()
  })

  it('marks idle handed-over agents with idle: true so resting handed workers do not spin their parent chat', () => {
    const baseRow = {
      kind: 'worker' as const,
      key: 'agent:local:pane-1',
      dispatchId: '',
      title: 'Handed agent',
      origin: { kind: 'session' as const, label: 'repo' },
      paneKey: 'pane-1',
      workspaceId: 'wt-1',
      at: 100,
      worker: null
    }
    const idleWorker = handedWorker({ ...baseRow, dot: 'idle' })
    expect(idleWorker.state).toBe('running')
    expect(idleWorker.idle).toBe(true)
    expect(chatRunningCount({ running: [idleWorker], runningTotal: 1 })).toBe(0)
    expect(botChatEffectiveLive({ live: 'idle', running: [idleWorker], runningTotal: 1 })).toBe(
      'idle'
    )

    const workingWorker = handedWorker({ ...baseRow, dot: 'working' })
    expect(workingWorker.state).toBe('running')
    expect(workingWorker.idle).toBeUndefined()
    expect(botChatEffectiveLive({ live: 'idle', running: [workingWorker], runningTotal: 1 })).toBe(
      'working'
    )

    const waitingWorker = handedWorker({ ...baseRow, dot: 'waiting' })
    expect(waitingWorker.state).toBe('needs-you')
    expect(waitingWorker.idle).toBeUndefined()
    expect(botChatEffectiveLive({ live: 'idle', running: [waitingWorker], runningTotal: 1 })).toBe(
      'needs-you'
    )
  })
})
