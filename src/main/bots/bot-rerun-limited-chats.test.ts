import { afterEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import {
  asRuntime,
  attachChat,
  botLoc,
  HOME,
  makeBot,
  testChatId
} from './bot-finished-chat-close.test-fixture'

const MONDAY = Date.parse('2026-11-23T09:00:00Z')
const TUESDAY = Date.parse('2026-11-24T09:00:00Z')

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

it("a successful Rerun closes its occurrence's limited chat, never a later occurrence's", async () => {
  const { host, store } = (rig = await createQueuedMessageTestRig({
    sessionId: HOME,
    location: botLoc()
  }))
  setStructuredAgentSessionHost(host)
  const sessions = runtimeBotAutomationSessions(
    asRuntime({ getExternalConversationSeam: () => ({ linkForSession: () => undefined }) })
  )
  const occurrence = { automationId: 'auto-1', bot: makeBot(HOME) }
  const limitedRun = async (n: number, scheduledFor: number) => {
    const sessionId = testChatId(n)
    expect(await attachChat(host, sessionId, `thread-${n}`)).toMatchObject({ ok: true })
    await host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
    await appendUsageLimitedTurn((await host.conversation(sessionId)).journal, {
      fence: store.getRecord(sessionId)!.lease.runtimeFence,
      resetsAt: null
    })
    await sessions.release(sessionId, {
      ...occurrence,
      scheduledFor,
      rerun: false,
      succeeded: false
    })
    return sessionId
  }
  const monday = await limitedRun(1, MONDAY)
  const tuesday = await limitedRun(2, TUESDAY)
  const open = () => [monday, tuesday].map((id) => store.isSessionInBackground(id))
  const succeeded = { ...occurrence, scheduledFor: MONDAY, succeeded: true }

  await sessions.release(testChatId(3), { ...succeeded, rerun: false })
  expect(open()).toEqual([true, true])
  await sessions.release(testChatId(4), { ...succeeded, rerun: true })
  expect(open()).toEqual([false, true])
})
