import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionClosedChat,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import { retireStructuredSessionTabsForWorktree } from '../../../runtime/workspaces/removal/structured-session-worktree-teardown'
import { setStructuredAgentSessionHost } from '../host/structured-agent-session-registry'
import {
  createRestTestRig,
  restTestSend,
  REST_TEST_CALLER,
  type RestTestRig
} from '../host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'

async function foundRestTestChat(rig: RestTestRig): Promise<void> {
  const attached = await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))
  if (!attached.ok) {
    throw new Error(`attach refused: ${attached.refusal.code}`)
  }
  await rig.store.setSessionTabVisibility(SESSION, true)
  const sent = await rig.host.send(REST_TEST_CALLER, restTestSend('hello', attached.fence))
  if (!sent.ok) {
    throw new Error(`send refused: ${sent.refusal.code}`)
  }
  await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalled())
}

const DAY = 24 * 60 * 60 * 1_000
const USER_CLOSE = { userClose: true }

let rig: RestTestRig

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

/** What a reader arriving now is told is closed. */
function listed(): AgentSessionClosedChat[] {
  let chats: AgentSessionClosedChat[] = []
  rig.host.subscribeStatus({
    id: 'late-reader',
    emit: (event: AgentSessionStatusEvent) => {
      if (event.type === 'snapshot' && !event.namingActiveSessionIds) {
        chats = event.closedChats ?? []
      }
    }
  })()
  return chats
}

const listedIds = () => listed().map((chat) => chat.sessionId)
const hide = (options?: { userClose?: boolean; background?: boolean }) =>
  rig.host.tabs.setSessionTabVisibility(SESSION, false, undefined, options)
const show = () => rig.host.tabs.setSessionTabVisibility(SESSION, true)
const changes = () => rig.statusEvents.filter((event) => event.type === 'closed-chats')

describe('closed chat list', () => {
  it('lists only what the user closed, until reopened, removed or its workspace goes', async () => {
    rig = await createRestTestRig()
    await foundRestTestChat(rig)

    await hide()
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBeUndefined()
    await show()
    await hide({ userClose: true, background: true })
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBeUndefined()
    // Tabless: there is no tab for this close to take.
    await hide(USER_CLOSE)
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBeUndefined()
    await show()
    expect(listedIds()).toEqual([])

    const marksAtTabCommits: (number | undefined)[] = []
    const stop = rig.store.onRecordsChanged((_ids, tabsChanged) => {
      if (tabsChanged) {
        marksAtTabCommits.push(rig.store.getRecord(SESSION)?.userClosedAt)
      }
    })
    rig.clock.now = HOST_TEST_NOW + 1_000
    await hide(USER_CLOSE)
    stop()
    expect(marksAtTabCommits).toEqual([HOST_TEST_NOW + 1_000])
    expect(changes().at(-1)).toMatchObject({
      upsert: [{ sessionId: SESSION, closedAt: HOST_TEST_NOW + 1_000 }],
      gone: []
    })

    const { location } = rig.store.getRecord(SESSION)!
    const moved = await rig.store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: location.workspaceId,
        toWorkspaceId: 'workspace-moved',
        toWorkspaceKind: location.workspaceKind
      }
    ])
    rig.host.tabs.rekeyWorkspaceLocations(moved)
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBe(HOST_TEST_NOW + 1_000)
    expect(changes().at(-1)).toMatchObject({
      upsert: [{ sessionId: SESSION, workspaceId: 'workspace-moved' }],
      gone: []
    })
    expect(listed()).toMatchObject([{ sessionId: SESSION, workspaceId: 'workspace-moved' }])

    await show()
    expect(changes().at(-1)).toMatchObject({ upsert: [], gone: [SESSION] })
    expect(listedIds()).toEqual([])

    // A clock that stepped back must not date the close before the reopen.
    rig.clock.now = HOST_TEST_NOW - DAY
    await hide(USER_CLOSE)
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBe(
      rig.store.getRecord(SESSION)?.reopenedAt
    )
    expect(listedIds()).toEqual([SESSION])

    await rig.store.clearUserClosedMarks([SESSION])
    expect(changes().at(-1)).toMatchObject({ upsert: [], gone: [SESSION] })
    await hide(USER_CLOSE)
    expect(listedIds()).toEqual([])

    await show()
    rig.clock.now = HOST_TEST_NOW + 2_000
    await hide(USER_CLOSE)
    await rig.restart()
    rig.clock.now = HOST_TEST_NOW + 400 * DAY
    expect(listed()).toMatchObject([{ sessionId: SESSION, closedAt: HOST_TEST_NOW + 2_000 }])

    setStructuredAgentSessionHost(rig.host)
    await retireStructuredSessionTabsForWorktree([{ sessionId: SESSION, agent: 'codex' }])
    expect(listedIds()).toEqual([])
  })

  it('does not relist a reopened chat after a non-user close when the clock stepped back', async () => {
    rig = await createRestTestRig()
    await foundRestTestChat(rig)
    rig.clock.now = HOST_TEST_NOW + DAY
    await hide(USER_CLOSE)
    expect(listedIds()).toEqual([SESSION])

    rig.clock.now = HOST_TEST_NOW
    await show()
    await hide()
    expect(listedIds()).toEqual([])

    await show()
    await hide(USER_CLOSE)
    await rig.host.tabs.showSessionTabs([SESSION])
    await hide()
    expect(listedIds()).toEqual([])
  })

  it.each([
    ['an orchestration worker chat', { isWorkerChat: () => true }],
    ['a chat in a bot home', { isBotHome: () => true }]
  ])('does not list %s', async (_name, deps) => {
    rig = await createRestTestRig(deps)
    await foundRestTestChat(rig)
    await hide(USER_CLOSE)
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBeUndefined()
  })

  it('does not list a chat with no message', async () => {
    rig = await createRestTestRig()
    await rig.host.attach(REST_TEST_CALLER, hostTestAttachParams(null))
    await show()
    await hide(USER_CLOSE)
    expect(rig.store.getRecord(SESSION)?.userClosedAt).toBeUndefined()
  })
})
