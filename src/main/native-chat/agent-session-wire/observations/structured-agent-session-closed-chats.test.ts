import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionClosedChat,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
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
  HOST_TEST_THREAD,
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

async function journal(turnId: string, ordinal: number, body: AgentJournalItemBody): Promise<void> {
  await rig.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.appendItem({ provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal }, body, {
      fence: rig.store.getRecord(SESSION)!.lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      observedAt: rig.clock.now
    })
}

const question = (state: 'pending' | 'cancelled'): AgentJournalItemBody => ({
  kind: 'question',
  question: 'Which branch?',
  options: [],
  resolution: { state, selectedOptionId: null, resolvedBy: null, resolvedAt: null }
})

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

    await rig.store.unlistChats([SESSION])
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

  it('keeps a chat Done while the turn it stopped winds down, until a later request', async () => {
    rig = await createRestTestRig()
    await foundRestTestChat(rig)
    const savedTurn = () => rig.store.getRecord(SESSION)?.lastTurn
    const first = { kind: 'turn', turnId: 'first', startedAt: HOST_TEST_NOW - 1_000 } as const
    await journal('first', 0, { ...first, state: 'running' })
    await journal('first', 1, question('pending'))
    await vi.waitFor(() => expect(savedTurn()?.at).toBe(HOST_TEST_NOW))

    const doneAt = HOST_TEST_NOW + 1_000
    rig.clock.now = doneAt
    expect(await rig.host.tabs.setSessionDone(SESSION, true)).toBe(true)
    // Listed while its tab is still open, so no reader sees it closed but not Done.
    expect(changes().at(-1)).toMatchObject({ upsert: [{ sessionId: SESSION, doneAt }] })
    rig.clock.now = HOST_TEST_NOW + 2_000
    await hide(USER_CLOSE)
    // Its prompt goes first, so the stopped turn reads as working once more.
    await journal('first', 1, question('cancelled'))
    await vi.waitFor(() =>
      expect(savedTurn()).toMatchObject({ state: 'open', at: first.startedAt })
    )
    await journal('first', 0, { ...first, state: 'interrupted' })
    await vi.waitFor(() => expect(savedTurn()?.state).toBe('settled'))
    expect(listed()).toMatchObject([{ closedAt: HOST_TEST_NOW + 2_000, doneAt }])
    await show()
    expect(listed()).toMatchObject([{ doneAt }])

    const startedAt = HOST_TEST_NOW + 3_000
    await journal('second', 0, { kind: 'turn', turnId: 'second', state: 'running', startedAt })
    await vi.waitFor(() => expect(savedTurn()?.at).toBe(startedAt))
    expect(listed()).toEqual([])
  })

  it.each([
    ['an orchestration worker chat', { isWorkerChat: () => true }],
    ['a chat in a bot home', { isBotHome: () => true }]
  ])('does not list %s', async (_name, deps) => {
    rig = await createRestTestRig(deps)
    await foundRestTestChat(rig)
    expect(await rig.host.tabs.setSessionDone(SESSION, true)).toBe(false)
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
