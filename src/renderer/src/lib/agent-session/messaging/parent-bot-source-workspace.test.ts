import { describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat, BotChatTreeRead } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotItem } from '#shared/bots/items/bot-items'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  deriveParentBotSendTarget,
  resolveBotItemForWorktree
} from './bot-family-notes-send-targets'
import { workspaceOrcaHostId, type ParentBotSourceWorkspace } from './parent-bot-source-workspace'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Claw',
    hostId: 'local',
    folder: 'claw',
    folderWorkspaceId: 'fw-bot-1',
    agent: 'codex',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'home-session-1',
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeChat(overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId: 'home-session-1',
    title: 'Home Chat',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

function makeItem(overrides: Partial<BotItem> = {}): BotItem {
  return {
    uid: 'item-uid-1',
    number: 42,
    owner: { botId: 'bot-1', name: 'Claw' },
    title: 'Send annotations to parent bot',
    description: null,
    doneMeans: null,
    status: 'working',
    chat: { id: 'thread-chat-1', kind: 'thread', title: 'Slack #frontend' },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 1000,
    createdAt: 900,
    updatedAt: 1000,
    closedAt: null,
    ...overrides
  }
}

function sourceAt(
  worktreeId: string,
  overrides: Partial<ParentBotSourceWorkspace> = {}
): ParentBotSourceWorkspace {
  return {
    worktreeId,
    hostId: LOCAL_EXECUTION_HOST_ID,
    botHostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

describe('parent-bot-source-workspace', () => {
  it('resolves the open linked item via dispatch link worktreeId and falls back to chatTree dispatchId for older hosts', () => {
    const worktreeId = 'repo::/tmp/wt-child'
    const closedItem = makeItem({
      uid: 'closed-1',
      number: 10,
      status: 'done',
      lastActivityAt: 5000,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_old',
          latest: null,
          title: 'Old worker',
          state: 'completed',
          host: null,
          startedAt: 100,
          settledAt: 200,
          report: null,
          worktreeId,
          pr: null
        }
      ]
    })
    const openItem = makeItem({
      uid: 'open-1',
      number: 42,
      status: 'working',
      lastActivityAt: 2000,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_live',
          latest: null,
          title: 'Active worker',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId,
          pr: null
        }
      ]
    })

    expect(resolveBotItemForWorktree(sourceAt(worktreeId), [closedItem, openItem])?.number).toBe(42)

    // Older host omits `worktreeId` on dispatch link: match via `chatTree` dispatchId (`latest` follow-up).
    const legacyHostItem = makeItem({
      uid: 'legacy-1',
      number: 77,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Continued worker',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const chatTree: Pick<BotChatTreeRead, 'chats'> = {
      chats: [
        makeChat({
          running: [
            {
              key: 'worker:ctx_followup',
              title: 'Continued worker',
              state: 'running',
              startedAt: 1000,
              worktreeId,
              dispatchId: 'ctx_followup'
            }
          ],
          runningTotal: 1
        })
      ]
    }
    expect(
      resolveBotItemForWorktree(sourceAt(worktreeId), [legacyHostItem], chatTree)?.number
    ).toBe(77)

    // Worker read failed (`worktreeId: null`): still recovers via `chatTree` dispatchId.
    const nullWorktreeItem = makeItem({
      uid: 'null-wt-1',
      number: 78,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Worker with null worktreeId',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId: null,
          pr: null
        }
      ]
    })
    expect(
      resolveBotItemForWorktree(sourceAt(worktreeId), [nullWorktreeItem], chatTree)?.number
    ).toBe(78)

    // Explicit different `worktreeId` stays authoritative even if `chatTree` shares the dispatchId.
    const otherWorktreeItem = makeItem({
      uid: 'other-wt-1',
      number: 79,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_root',
          latest: 'ctx_followup',
          title: 'Worker on another worktree',
          state: 'working',
          host: null,
          startedAt: 1000,
          settledAt: null,
          report: null,
          worktreeId: 'repo::/tmp/wt-other',
          pr: null
        }
      ]
    })
    expect(
      resolveBotItemForWorktree(sourceAt(worktreeId), [otherWorktreeItem], chatTree)
    ).toBeNull()
  })

  it('never routes notes to the item or chat of a same-id workspace on another host', () => {
    const worktreeId = 'repo::/tmp/wt-twin'
    const serverA = toRuntimeExecutionHostId('server-a')
    const serverB = toRuntimeExecutionHostId('server-b')
    const link = (ref: string, host: { host: string | null; hostEnvironmentId?: string }) => ({
      kind: 'dispatch' as const,
      ref,
      latest: null,
      title: ref,
      state: 'working' as const,
      startedAt: 1000,
      settledAt: null,
      report: null,
      worktreeId,
      pr: null,
      ...host
    })
    const localItem = makeItem({ number: 1, links: [link('ctx_l', { host: null })] })
    const pairedItem = makeItem({
      number: 2,
      lastActivityAt: 9000,
      links: [link('ctx_a', { host: 'Server A', hostEnvironmentId: 'server-a' })]
    })
    const items = [localItem, pairedItem]
    const onA = sourceAt(worktreeId, { hostId: serverA })
    expect(resolveBotItemForWorktree(sourceAt(worktreeId), items)?.number).toBe(1)
    expect(resolveBotItemForWorktree(onA, items)?.number).toBe(2)
    expect(resolveBotItemForWorktree(sourceAt(worktreeId), [pairedItem])).toBeNull()

    // A bot on Server A calls its own workspaces local; this computer's twin is not one of them.
    const botOnA = { botHostId: serverA }
    expect(resolveBotItemForWorktree({ ...onA, ...botOnA }, [localItem])?.number).toBe(1)
    expect(resolveBotItemForWorktree(sourceAt(worktreeId, botOnA), [localItem])).toBeNull()

    const worker = (dispatchId: string, startedAt: number, host: object) => ({
      key: dispatchId,
      title: dispatchId,
      state: 'running' as const,
      startedAt,
      worktreeId,
      dispatchId,
      ...host
    })
    const side = (chatId: string, running: BotChatTreeChat['running']) =>
      makeChat({ chatId, title: chatId, origin: 'side', running, runningTotal: running.length })
    const chats = [
      makeChat(),
      side('chat-local', [worker('ctx_l', 1000, { host: 'local' })]),
      side('chat-a', [worker('ctx_a', 5000, { host: 'remote', hostId: serverA })])
    ]
    // An older host's links name no workspace: only the source host's Dispatches may match.
    const legacy = items.map((item) => ({
      ...item,
      links: item.links.map((entry) =>
        entry.kind === 'dispatch' ? { ...entry, worktreeId: undefined } : entry
      )
    }))
    expect(resolveBotItemForWorktree(sourceAt(worktreeId), legacy, { chats })?.number).toBe(1)
    expect(resolveBotItemForWorktree(onA, legacy, { chats })?.number).toBe(2)

    const chatOf = (
      source: ParentBotSourceWorkspace,
      tree: Partial<BotChatTreeRead> = {}
    ): string | null =>
      deriveParentBotSendTarget({
        bot: makeBot(),
        source,
        chatTree: { chats, workspaceChats: { [worktreeId]: 'chat-a' }, ...tree },
        linkedItem: null,
        hostOffline: false
      }).sessionId
    const workspaceChatsByHost = {
      [`local\0${worktreeId}`]: 'chat-local',
      [`${serverA}\0${worktreeId}`]: 'chat-a'
    }
    expect(chatOf(sourceAt(worktreeId), { workspaceChatsByHost })).toBe('chat-local')
    expect(chatOf(onA, { workspaceChatsByHost })).toBe('chat-a')
    expect(chatOf(sourceAt(worktreeId, { hostId: serverB }), { workspaceChatsByHost })).toBe(
      'home-session-1'
    )
    expect(chatOf(sourceAt(worktreeId, botOnA), { workspaceChatsByHost })).toBe('home-session-1')

    // Older host: a shared id goes by the workers' own hosts, else Home Chat, never the bare map.
    expect(chatOf(sourceAt(worktreeId))).toBe('chat-local')
    expect(chatOf(sourceAt(worktreeId), { chats: [chats[0], chats[2]] })).toBe('home-session-1')
    const idleChats = [makeChat(), side('chat-a', [])]
    const withTwin = sourceAt(worktreeId, { knownHostIds: [LOCAL_EXECUTION_HOST_ID, serverA] })
    expect(chatOf(withTwin, { chats: idleChats })).toBe('home-session-1')
    expect(chatOf(sourceAt(worktreeId), { chats: idleChats })).toBe('chat-a')
  })

  it('names an SSH workspace by the Orca host that runs its Dispatches', () => {
    const hostId = toSshExecutionHostId('box')
    expect(workspaceOrcaHostId({ hostId })).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(workspaceOrcaHostId({ hostId, runtimeOwnerEnvironmentId: 'server-a' })).toBe(
      toRuntimeExecutionHostId('server-a')
    )
  })
})
