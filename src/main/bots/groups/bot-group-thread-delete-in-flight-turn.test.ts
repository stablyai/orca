import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupTurn } from '#shared/bots/groups/bot-group'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { QueuedMessageAdmissionUnavailableError } from '../../native-chat/agent-session-journal/queued-messages/queued-message-consume-error'
import * as structuredClose from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import * as botSideChatHandover from '../runs/bot-side-chat-handover'
import { deliverTurn } from './bot-group-delivery'
import { deleteBotGroupThread } from './bot-group-membership'
import { assertBotGroupQueuedMessageAllowed } from './bot-group-runtime'
import { room, setup } from './bot-group-recovery.test-fixture'

function makeTurn(sessionId: string, operationId: string): BotGroupTurn {
  return {
    operationId,
    botId: 'scout',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId
  }
}

function setupInFlightTurnDelete(tag: string) {
  const memberSessionId = `bot-group-member-${tag}`
  const threadId = `bot-group-thread-${tag}`
  const operationId = `op-${tag}`
  const messageId = `msg-${tag}`
  const base = room(`group-${tag}`)
  const send = vi.fn(async () => ({
    ok: true as const,
    value: {
      clientMessageId: operationId,
      queued: { messageId: operationId, state: 'waiting' as const }
    }
  }))
  const { groups, store } = setup({
    bots: {
      records: {
        departures: { leaving: () => new Set<string>(), turnsAway: () => {} },
        enabled: () => true,
        assertEnabled: () => {},
        list: () => [{ id: 'scout', name: 'Scout', hostId: 'local', folderWorkspaceId: 'fw-scout' }]
      }
    },
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow host stub exercises queued admission and send during in-flight thread deletion.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getRecord: () => null,
        getConversation: (id: string) =>
          id === memberSessionId
            ? { sessionId: id, location: { workspaceId: folderWorkspaceKey('fw-scout') } }
            : null,
        listConversations: () => [],
        requireWritableRecord: () => ({ lease: { runtimeFence: 1 } })
      },
      adapter: {},
      agents: { capabilities: () => ({}) }
    },
    hasSession: () => true,
    mayHaveRunningTurn: () => false,
    reads: { agentStarting: () => false, startWindingDown: () => false },
    tabs: { isSessionTabVisible: () => false },
    journalReads: async () => ({
      operationSent: async () => false,
      runningRequest: async () => null
    }),
    send,
    waitForSendSettlement: vi.fn(),
    publishBackgroundTasks: () => {}
  } as never)
  store.put({
    ...base,
    threads: [
      { id: threadId, createdAt: 10, members: [{ botId: 'scout', sessionId: memberSessionId }] }
    ]
  })
  const message = store.append(
    {
      id: messageId,
      groupId: base.id,
      threadId,
      author: { kind: 'owner' },
      text: `Prompt ${tag}`,
      createdAt: 200,
      turns: [makeTurn(memberSessionId, operationId)]
    },
    new Map([[operationId, `ctx-${tag}`]]),
    (m) => m.text
  )
  return { base, groups, store, message, memberSessionId, threadId, operationId, messageId, send }
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
})

describe('deleteBotGroupThread (in-flight pending turn deferral)', () => {
  it('keeps a pending turn pending during in-flight thread deletion and delivers it after rollback', async () => {
    const {
      base,
      groups,
      store,
      message,
      memberSessionId,
      threadId,
      operationId,
      messageId,
      send
    } = setupInFlightTurnDelete('rollback-turn')
    let releaseClose!: () => void
    vi.spyOn(structuredClose, 'closeStructuredAgentSessionChild').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseClose = () =>
            resolve({
              stopped: false,
              closeAttempted: true,
              reason: 'provider child exit was not proven'
            })
        })
    )

    const deleting = deleteBotGroupThread(groups, { groupId: base.id, threadId })
    await vi.waitFor(() => {
      expect(groups.isDeletingThread(base.id, threadId)).toBe(true)
    })

    expect(() =>
      assertBotGroupQueuedMessageAllowed(groups.runtime, memberSessionId, operationId)
    ).toThrow(QueuedMessageAdmissionUnavailableError)
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()

    const delivering = deliverTurn(groups, message, message.turns[0]!)
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
    expect(store.pendingContext(operationId)).toBe('ctx-rollback-turn')
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()

    releaseClose()
    await expect(deleting).rejects.toMatchObject({
      name: 'BotFailureError',
      data: { botFailure: { code: 'groupThreadCloseFailed' } }
    })
    expect(await delivering).toEqual(expect.any(String))
    expect(send).toHaveBeenCalledTimes(1)
    expect(store.message(messageId)?.turns[0]?.error).toBeUndefined()
    expect(store.pendingContext(operationId)).toBeNull()
  })

  it('aborts a waiting pending turn cleanly without sending when an in-flight thread deletion commits', async () => {
    vi.spyOn(botSideChatHandover, 'handOverBotChatToHome').mockResolvedValue({
      handedOver: false,
      targetSessionId: null,
      notified: false
    })
    const { base, groups, store, message, threadId, send } = setupInFlightTurnDelete('commit-turn')
    let releaseClose!: () => void
    vi.spyOn(structuredClose, 'closeStructuredAgentSessionChild').mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseClose = () => resolve({ stopped: true, closeAttempted: true })
        })
    )

    const deleting = deleteBotGroupThread(groups, { groupId: base.id, threadId })
    await vi.waitFor(() => {
      expect(groups.isDeletingThread(base.id, threadId)).toBe(true)
    })

    const delivering = deliverTurn(groups, message, message.turns[0]!)
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()

    releaseClose()
    await deleting
    await expect(delivering).resolves.toBeUndefined()
    expect(send).not.toHaveBeenCalled()
    expect(store.roomMessages(base.id, threadId, 40)).toEqual([])
    expect(store.pendingReplyIntents(0)).toEqual([])
  })
})
