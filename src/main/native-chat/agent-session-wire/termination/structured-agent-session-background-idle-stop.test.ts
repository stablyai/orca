import { afterEach, expect, it } from 'vitest'
import { nativeChatBackgroundIdleStopMs } from '../../../../shared/native-chat/settings/native-chat-idle-stop'
import {
  createRestTestRig,
  foundRestTestChat,
  REST_TEST_CALLER,
  restTestSend,
  sweepOnce,
  type RestTestRig
} from '../host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../host/testing/structured-agent-session-host-test-data.test-fixture'

// A chat with no tab (a bot's background run, a worker) stops its agent after the shorter
// background window; a Home Chat and a chat with work owed keep theirs; the next send resumes.
const MINUTE = 60_000
const settings = { nativeChatIdleStopMinutes: 30, nativeChatBackgroundIdleStopMinutes: 15 }
let rig: RestTestRig

afterEach(() => rig.dispose())

async function idleBackgroundChat(
  homeChats: Parameters<typeof nativeChatBackgroundIdleStopMs>[1] = [],
  allChatsMs: number | null = 30 * MINUTE
) {
  rig = await createRestTestRig({
    idleSweep: {
      intervalMs: 3_600_000,
      idleMs: () => allChatsMs,
      backgroundIdleMs: (sessionId) =>
        nativeChatBackgroundIdleStopMs(settings, homeChats, sessionId)
    }
  })
  await foundRestTestChat(rig)
  await rig.store.setSessionTabVisibility(SESSION, false, undefined, { background: true })
  expect(rig.store.isSessionInBackground(SESSION)).toBe(true)
  // A sweep with no idle time stops nothing and lets the founding send's writes land.
  await sweepOnce(rig.host)
  expect(running()).toBeDefined()
}

const running = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child

/** Idle `minutes` since the chat's last activity; a slow runtime may record the founding send late. */
function idleFor(minutes: number): Promise<void> {
  const sessions = rig.host.collaboratorsForTests().sessions
  rig.clock.now = (sessions.lastActivityAt(SESSION) ?? rig.clock.now) + minutes * MINUTE
  return sweepOnce(rig.host)
}

it('stops a finished background chat after its window and resumes it on the next send', async () => {
  await idleBackgroundChat()
  await idleFor(14)
  expect(running()).toBeDefined()

  await idleFor(16)
  await expect.poll(running).toBeUndefined()
  expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)

  const sent = await rig.host.send(REST_TEST_CALLER, restTestSend('again'))
  expect(sent).toMatchObject({ ok: true })
  await expect.poll(() => rig.adapter.acquire.mock.calls.length).toBe(2)
  await expect.poll(() => rig.adapter.dispatch.mock.calls.length).toBe(2)
})

it("keeps a Home Chat's agent to the general window", async () => {
  await idleBackgroundChat([{ chatSessionId: SESSION }])
  await idleFor(20)
  expect(running()).toBeDefined()
})

it("keeps a teammate's Home Chat to the general window", async () => {
  await idleBackgroundChat([
    {
      chatSessionId: 'owner-home',
      shares: [
        {
          kind: 'account',
          shareId: 'share-1',
          accountId: 'teammate-1',
          email: 'teammate@example.com',
          addedAt: 0,
          homeSessionId: SESSION
        }
      ]
    }
  ])
  await idleFor(20)
  expect(running()).toBeDefined()
})

it('releases a finished background chat early only when the general window allows it', async () => {
  await idleBackgroundChat([], null)
  await rig.host.releaseIdleSession(SESSION)
  expect(running()).toBeDefined()
})

it('keeps a background chat whose agent says it is still working', async () => {
  await idleBackgroundChat()
  rig.adapter.confirmIdle.mockResolvedValue('busy')
  await idleFor(20)
  expect(running()).toBeDefined()
})

it('keeps a background chat that is waiting on mail', async () => {
  await idleBackgroundChat()
  rig.adapter.holdsDispatch.mockReturnValue(true)
  await idleFor(60)
  expect(running()).toBeDefined()
})

it('stops a background chat even when every chat is set to Never, unless its own is Never', async () => {
  await idleBackgroundChat([], null)
  await idleFor(16)
  await expect.poll(running).toBeUndefined()
  expect(
    nativeChatBackgroundIdleStopMs({ nativeChatBackgroundIdleStopMinutes: 0 }, [], SESSION)
  ).toBeNull()
})
