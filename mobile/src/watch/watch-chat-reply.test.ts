import * as z from 'zod'
import { watchChatKey } from './watch-chat-address'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sendWatchChatReply } from './watch-chat-reply'
import { buildWatchSnapshot, type WatchSnapshotChat } from './watch-snapshot'
import { findLiveWatchThread } from './watch-thread-target'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const botChat = { botId: 'bot-1', chatId: null }
const host = { hostId: 'host-1', name: 'Fixture', connection: 'connected' as const }

it('keeps an open Home thread address and sends exactly once when its owner changes', async () => {
  const old: WatchSnapshotChat = {
    hostId: host.hostId,
    botChat,
    sessionId: 'old-session',
    workspaceId: 'workspace',
    workspaceName: 'Fixture',
    agent: 'codex',
    updatedAt: 10,
    projectedStatus: 'idle'
  }
  const sources = { chats: [old], terminals: [], feed: [], prompts: [] }
  const key = watchChatKey(old)
  const target = findLiveWatchThread(sources, key)
  if (!target) {
    throw new Error('Watch could not open the projected thread')
  }

  let live = 'old-session'
  const attempts: Array<{ sessionId: string; clientOperationId: string }> = []
  const client: RpcClient = {
    async sendRequest(method, params) {
      let result: unknown
      switch (method) {
        case 'bots.chatTree':
          result = {
            workspaceChats: {},
            chats: [
              {
                chatId: live,
                title: 'Home Chat',
                origin: 'home',
                live: 'idle',
                lastActiveAt: 1,
                unread: false,
                closed: false,
                running: [],
                runningTotal: 0,
                finished: [],
                finishedTotal: 0,
                failedTotal: 0
              }
            ]
          }
          break
        case 'agentSession.send': {
          const { envelope } = z
            .object({
              envelope: z.object({ sessionId: z.string(), clientOperationId: z.string() })
            })
            .parse(params)
          attempts.push(envelope)
          if (live === 'old-session') {
            live = 'new-session'
            result = { ok: false, refusal: { code: 'agent_session_checkpoint_stale' } }
          } else {
            result = {
              ok: true,
              value: {
                clientMessageId: envelope.clientOperationId,
                submission: { dispatchState: 'pending' }
              }
            }
          }
          break
        }
        default:
          result = {}
      }
      return { id: 'rpc', ok: true, result }
    },
    subscribe(method, params, onData) {
      if (method === 'agentSession.subscribe') {
        const { sessionId } = z.object({ sessionId: z.string() }).parse(params)
        const epoch = sessionId
        onData({
          type: 'snapshot',
          sessionId,
          fence: 1,
          page: {
            sessionId,
            epoch,
            items: [],
            submissions: [],
            removedItemIds: [],
            direction: 'tail',
            window: { oldest: null, newest: null, nextCursor: { epoch, sequence: 0 } },
            hasOlder: false,
            hasNewer: false
          }
        })
      }
      return () => {}
    },
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    updateTerminalSubscriptionViewport() {},
    notifyForeground() {},
    close() {}
  }
  const result = await sendWatchChatReply(client, target, 'From Apple Watch', (sessionId) => {
    if (sessionId !== old.sessionId) {
      sources.chats = [{ ...old, sessionId, previousSessionIds: [old.sessionId] }]
    }
  })
  expect(result.outcome).toBe('accepted')
  expect(attempts.map(({ sessionId }) => sessionId)).toEqual(['old-session', 'new-session'])
  expect(attempts[0]?.clientOperationId).toMatch(/^\d{13}-[0-9a-f]{32}$/)
  expect(attempts[1]?.clientOperationId).toBe(attempts[0]?.clientOperationId)
  expect(buildWatchSnapshot({ ...sources, now: 20, hosts: [host] }).sessions[0]?.key).toBe(key)
  expect(findLiveWatchThread(sources, 'host-1|chat|old-session')?.id).toBe('new-session')
})
