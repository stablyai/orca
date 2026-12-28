import { describe, expect, it } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type {
  BotChatTreeChat,
  BotChatTreeRead,
  BotChatTreeWorker
} from '#shared/bots/chat-tree/bot-chat-tree'
import { deriveNotesSendBotChatTargets } from './notes-send-bot-chat-targets'

const WORKTREE_ID = 'repo-1::/tmp/repo-1'

function makeChat(chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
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

function makeRead(
  chats: readonly BotChatTreeChat[],
  workspaceChatsByHost?: Record<string, string>
): BotChatTreeRead {
  return {
    chats: [...chats],
    workspaceChats: {},
    ...(workspaceChatsByHost ? { workspaceChatsByHost } : {})
  }
}

function makeWorker(overrides: Partial<BotChatTreeWorker> = {}): BotChatTreeWorker {
  return { key: 'worker-1', title: 'worker', state: 'done', startedAt: 1, ...overrides }
}

describe('deriveNotesSendBotChatTargets', () => {
  // Misdelivery: notes meant for this workspace must never land in the chat of a same-id workspace
  // on another host, nor in a chat that closed since the menu opened.
  it('lists only the chat the bot placed this workspace under on the workspace host', () => {
    const read = makeRead(
      [makeChat('chat-here'), makeChat('chat-other-host'), makeChat('chat-other-worktree')],
      {
        'local\0repo-1::/tmp/repo-1': 'chat-here',
        'runtime:other\0repo-1::/tmp/repo-1': 'chat-other-host',
        'local\0repo-2::/tmp/repo-2': 'chat-other-worktree'
      }
    )
    const localBot = makeTestBot({ id: 'bot-local', hostId: 'local' })
    const remoteBot = Object.assign(makeTestBot({ id: 'bot-remote' }), {
      hostId: 'runtime:bot-host' as const
    })

    expect(
      deriveNotesSendBotChatTargets(
        [
          { bot: localBot, read },
          { bot: remoteBot, read }
        ],
        WORKTREE_ID,
        'local',
        new Set()
      ).map((target) => target.key)
    ).toEqual(['local\0bot-local\0chat-here'])
    expect(
      deriveNotesSendBotChatTargets(
        [{ bot: remoteBot, read }],
        WORKTREE_ID,
        'runtime:bot-host',
        new Set()
      ).map((target) => target.key)
    ).toEqual(['runtime:bot-host\0bot-remote\0chat-here'])
  })

  it('sends to the /clear successor and leaves out closed chats, runs and listed agents', () => {
    const dispatched = makeWorker({ dispatchId: 'd1', worktreeId: WORKTREE_ID })
    const read = makeRead([
      makeChat('chat-cleared', { liveSessionId: 'session-after-clear', finished: [dispatched] }),
      makeChat('chat-closed', { closed: true, finished: [dispatched] }),
      makeChat('chat-run', { run: { automationId: 'a1', runId: 'r1' }, finished: [dispatched] }),
      makeChat('chat-open-here', { finished: [dispatched] }),
      makeChat('chat-cleared-here', { liveSessionId: 'session-open-here', finished: [dispatched] })
    ])

    const targets = deriveNotesSendBotChatTargets(
      [{ bot: makeTestBot(), read }],
      WORKTREE_ID,
      'local',
      new Set(['chat-open-here', 'session-open-here'])
    )

    expect(targets.map((target) => target.sessionId)).toEqual(['session-after-clear'])
  })

  it('keeps every bot that placed the workspace, waiting chats first', () => {
    const dispatched = makeWorker({ dispatchId: 'd1', worktreeId: WORKTREE_ID })
    const withoutPlacement = makeRead([
      makeChat('chat-elsewhere', {
        finished: [makeWorker({ dispatchId: 'd2', worktreeId: 'other' })]
      })
    ])
    const placed = makeRead([
      makeChat('chat-idle-old', { lastActiveAt: 10, finished: [dispatched] }),
      makeChat('chat-replying', { live: 'replying', lastActiveAt: 20, finished: [dispatched] }),
      makeChat('chat-needs-you', { live: 'needs-you', lastActiveAt: 5, finished: [dispatched] }),
      makeChat('chat-idle-new', { lastActiveAt: 30, finished: [dispatched] })
    ])

    const targets = deriveNotesSendBotChatTargets(
      [
        { bot: makeTestBot({ id: 'bot-a' }), read: withoutPlacement },
        { bot: makeTestBot({ id: 'bot-b' }), read: placed }
      ],
      WORKTREE_ID,
      'local',
      new Set()
    )

    expect(targets.map((target) => target.chat.chatId)).toEqual([
      'chat-needs-you',
      'chat-replying',
      'chat-idle-new',
      'chat-idle-old'
    ])
  })

  it('falls back to an older host showing only the dispatched workers', () => {
    const read = makeRead([
      makeChat('chat-dispatched', {
        finished: [makeWorker({ dispatchId: 'd1', worktreeId: WORKTREE_ID })]
      }),
      makeChat('chat-extra', { finished: [makeWorker({ worktreeId: WORKTREE_ID })] }),
      makeChat('chat-remote', {
        finished: [
          makeWorker({ dispatchId: 'd2', worktreeId: WORKTREE_ID, hostId: 'runtime:other' })
        ]
      })
    ])

    const targets = deriveNotesSendBotChatTargets(
      [{ bot: makeTestBot(), read }],
      WORKTREE_ID,
      'local',
      new Set()
    )

    expect(targets.map((target) => target.chat.chatId)).toEqual(['chat-dispatched'])
  })
})
