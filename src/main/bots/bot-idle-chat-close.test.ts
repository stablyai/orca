import { expect, it, onTestFinished, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  asStub,
  botLoc,
  HOME,
  TASK_CHAT,
  makeBot,
  attachChat
} from './bot-finished-chat-close.test-fixture'
import type { RpcContext } from '../runtime/rpc/core'
import {
  ChatCloseParams,
  OptionsParams
} from '../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { closeIdleChat } from '../runtime/rpc/methods/structured-sessions/conversation/close-idle-chat'

it('keeps guarded close requests incompatible with an unguarded host', () => {
  const request = { idleSessionId: TASK_CHAT }
  expect(OptionsParams.safeParse(request).success).toBe(false)
  expect(ChatCloseParams.parse(request)).toEqual(request)
  expect(ChatCloseParams.safeParse({ ...request, sessionId: HOME }).success).toBe(false)
  expect(ChatCloseParams.safeParse({ idleSessionId: '' }).success).toBe(false)
})

it('closes only an idle owner side chat and keeps its agent read history', async () => {
  const r = await createQueuedMessageTestRig({
    sessionId: TASK_CHAT,
    location: botLoc(),
    restartable: true
  })
  setStructuredAgentSessionHost(r.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await r.dispose()
  })
  await eventually(() =>
    expect(r.host.collaboratorsForTests().sessions.get(TASK_CHAT)?.child?.phase).toBe('ready')
  )
  await r.host.setSessionTabVisibility(TASK_CHAT, true)
  await attachChat(r.host, HOME, 'thread-home')
  await r.host.setSessionTabVisibility(HOME, true)
  const tabPeople = new Map<string, string[]>()
  const runtime = {
    bots: { list: () => [makeBot(HOME)] },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    chatTabPeople: (id: string) => tabPeople.get(id) ?? ['owner'],
    chatTabPersonOf: () => 'owner',
    closeChatTabs: async () => ({ hostList: true }),
    captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
    currentLocalStructuredSessionPresentation: () => null,
    retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
    removeCapturedStructuredSessionSavedTabs: vi.fn()
  }
  const ctx = asStub<RpcContext>({ runtime })
  await expect(closeIdleChat(HOME, ctx)).rejects.toThrow(/Home Chat/)
  const id = await r.workingSend()
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/working/)
  await r.settleAccepted(id, 'one')
  await eventually(() => expect(r.host.readStatusSummary(TASK_CHAT)?.status).toBe('idle'))
  tabPeople.set(TASK_CHAT, ['owner', 'teammate:finish-bot:acct-2'])
  await expect(closeIdleChat(TASK_CHAT, ctx)).rejects.toThrow(/personal chat/)
  tabPeople.clear()
  const before = await r.host.reads.agentReadPage(TASK_CHAT, 10)
  expect(before.entries.length).toBeGreaterThan(0)
  expect(await closeIdleChat(TASK_CHAT, ctx)).toMatchObject({
    closed: true,
    sessionId: TASK_CHAT
  })
  expect(r.host.isSessionTabVisible(HOME)).toBe(true)
  expect(r.host.isSessionTabVisible(TASK_CHAT)).toBe(false)
  expect((await r.host.reads.agentReadPage(TASK_CHAT, 10)).entries).toEqual(before.entries)
})
