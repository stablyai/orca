import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import { AgentSessionChatPlacesState } from '#shared/agent-session/conversation-naming/agent-session-chat-places'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusStructuredSessionSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from '../../../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import type { RpcContext } from '../../../../runtime/rpc/core'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import type { StructuredAgentSessionStatusSink } from '../../observations/structured-agent-session-status-ownership'
import { syncStructuredSessionLocationFromStore } from '../structured-agent-session-host-tabs'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const FOLDER_LOCATION: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'folder:ws-1',
  workspaceKind: 'folder'
}
const MIGRATED_LOCATION: AgentSessionExecutionLocation = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'repo-anchor::/projects/acme::workspace:ws-1',
  workspaceKind: 'git-worktree'
}

type SinkCall = {
  op: 'publish' | 'forget'
  workspaceId: string
  workspaceKind: AgentStatusStructuredSessionSubject['workspaceKind']
}

function createSinkRecorder() {
  const calls: SinkCall[] = []
  const sink: StructuredAgentSessionStatusSink = {
    publish: (_summary, subject) =>
      calls.push({
        op: 'publish',
        workspaceId: subject.workspaceId,
        workspaceKind: subject.workspaceKind
      }),
    forget: (subject) =>
      calls.push({
        op: 'forget',
        workspaceId: subject.workspaceId,
        workspaceKind: subject.workspaceKind
      })
  }
  return { calls, sink }
}

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

let nextConnection = 0

async function openStatusStream(options: {
  clientKind?: 'mobile' | 'runtime'
  callerScope?: RpcContext['callerScope']
  signal?: AbortSignal
}) {
  const events: AgentSessionStatusEvent[] = []
  const cleanups = new Map<string, () => void>()
  const method = STRUCTURED_AGENT_SESSION_STATUS_METHODS[0]!
  const ctx = {
    runtime: {
      registerSubscriptionCleanup: (id: string, cleanup: () => void) => cleanups.set(id, cleanup),
      cleanupSubscription: (id: string) => {
        const fn = cleanups.get(id)
        cleanups.delete(id)
        fn?.()
      },
      bots: undefined,
      parts: { chats: { restoreStructuredAgentSessionTabs: () => undefined } }
    },
    connectionId: `conn-${++nextConnection}`,
    clientKind: options.clientKind,
    clientCapabilities:
      options.clientKind !== undefined ? [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY] : undefined,
    callerScope: options.callerScope,
    signal: options.signal
  }
  await method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribeStatus declares params: null and ignores params.
    null as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context for agentSession.subscribeStatus stream verification.
    ctx as unknown as RpcContext,
    (event) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentSession.subscribeStatus only emits AgentSessionStatusEvent frames.
      events.push(event as AgentSessionStatusEvent)
    }
  )
  return {
    events,
    close: () => {
      for (const fn of Array.from(cleanups.values())) {
        fn()
      }
      cleanups.clear()
    }
  }
}

describe('StructuredAgentSessionHost workspace rekey', () => {
  it('relocates live sessions, seeded at-rest status, and adopted handles without detaching', async () => {
    const recorder = createSinkRecorder()
    rig = await createQueuedMessageTestRig({
      restartable: true,
      location: FOLDER_LOCATION,
      hostDeps: { statusSink: recorder.sink }
    })
    const events: AgentSessionStatusSummary[] = []
    rig.host.subscribeStatus({
      id: 'listener',
      emit: (event: AgentSessionStatusEvent) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          events.push(event.session)
        }
      }
    })
    await rig.host.tabs.setSessionTabVisibility(SESSION, true)
    await rig.settleAccepted(await rig.workingSend(), 'done')
    await eventually(() =>
      expect(recorder.calls.some((c) => c.workspaceId === FOLDER_LOCATION.workspaceId)).toBe(true)
    )

    recorder.calls.length = 0
    events.length = 0
    const updated = await rig.store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: FOLDER_LOCATION.workspaceId,
        toWorkspaceId: MIGRATED_LOCATION.workspaceId,
        toWorkspaceKind: MIGRATED_LOCATION.workspaceKind,
        executionHostId: 'local',
        toWslDistro: null
      }
    ])
    expect(updated).toEqual([SESSION])
    rig.host.tabs.rekeyWorkspaceLocations(updated)

    const live = await rig.host.conversation(SESSION)
    expect(live.params.location).toEqual(MIGRATED_LOCATION)
    expect(live.journal.identity.workspaceId).toBe(MIGRATED_LOCATION.workspaceId)
    await eventually(() => {
      expect(recorder.calls).toContainEqual({
        op: 'forget',
        workspaceId: FOLDER_LOCATION.workspaceId,
        workspaceKind: 'folder'
      })
      expect(recorder.calls).toContainEqual({
        op: 'publish',
        workspaceId: MIGRATED_LOCATION.workspaceId,
        workspaceKind: 'git-worktree'
      })
    })
    await eventually(() =>
      expect(events.some((e) => e.workspaceId === MIGRATED_LOCATION.workspaceId)).toBe(true)
    )

    // Restart into at-rest state, seed status, and verify relocation without attaching the session.
    const secondTarget = 'repo-anchor::/projects/acme::workspace:ws-2'
    await rig.restartHostProcess()
    await rig.store.updateRecord(SESSION, {
      kind: 'last-turn',
      lastTurn: { state: 'settled', at: NOW, outcome: 'success', prompt: 'hi', reply: 'hello' }
    })
    recorder.calls.length = 0
    await rig.host.tabs.seedSessionTabs([SESSION])
    recorder.calls.length = 0
    await rig.store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: MIGRATED_LOCATION.workspaceId,
        toWorkspaceId: secondTarget,
        toWorkspaceKind: 'git-worktree',
        executionHostId: 'local',
        toWslDistro: null
      }
    ])
    rig.host.tabs.rekeyWorkspaceLocations([SESSION])
    expect(rig.host.hasSession(SESSION)).toBe(false)
    expect(recorder.calls).toEqual([
      { op: 'forget', workspaceId: MIGRATED_LOCATION.workspaceId, workspaceKind: 'git-worktree' },
      { op: 'publish', workspaceId: secondTarget, workspaceKind: 'git-worktree' }
    ])

    // Adoption sync refreshes an in-flight opened handle to the current store location.
    const stale = await rig.host.conversation(SESSION)
    stale.params = { ...stale.params, location: FOLDER_LOCATION }
    stale.journal.identity.workspaceId = FOLDER_LOCATION.workspaceId
    syncStructuredSessionLocationFromStore(rig.store, SESSION, stale)
    expect(stale.params.location.workspaceId).toBe(secondTarget)
    expect(stale.journal.identity.workspaceId).toBe(secondTarget)
  })

  it('publishes moved closed chat places, close-vs-delete replay, and mobile parity on subscribeStatus', async () => {
    rig = await createQueuedMessageTestRig({
      restartable: true,
      location: FOLDER_LOCATION
    })
    setStructuredAgentSessionHost(rig.host)
    await rig.host.tabs.setSessionTabVisibility(SESSION, true)
    await rig.settleAccepted(await rig.workingSend(), 'done')

    // Close the chat so it has neither live handle nor visible tab, then subscribe desktop + mobile.
    await rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await rig.host.close(SESSION, 'user-close')
    expect(rig.host.hasSession(SESSION)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(SESSION)).toBe(false)

    const desktop = await openStatusStream({ clientKind: 'runtime' })
    const mobile = await openStatusStream({ clientKind: 'mobile' })
    const desktopInitial = desktop.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> =>
        event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
    )
    const mobileInitial = mobile.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> =>
        event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
    )
    expect(desktopInitial?.chatPlaces).toEqual({
      workspaces: [FOLDER_LOCATION.workspaceId],
      positions: [[0, expect.any(Number)]],
      replace: true
    })
    expect(mobileInitial?.chatPlaces).toBeUndefined()

    const places = new AgentSessionChatPlacesState()
    const changedIds: string[] = []
    for (const event of desktop.events) {
      places.applyEvent(event, {
        firstNamingForSubscription: event === desktopInitial,
        allowPlaces: true,
        onChangedId: (id) => changedIds.push(id)
      })
    }
    expect(places.getSnapshot().supported).toBe(true)
    expect(places.getSnapshot().workspaces).toEqual([FOLDER_LOCATION.workspaceId])
    expect(places.getSnapshot().places.get(SESSION)?.workspaceIndex).toBe(0)

    // Rekey the closed chat: desktop receives a single place patch without recreating a tab or status row.
    desktop.events.length = 0
    mobile.events.length = 0
    changedIds.length = 0
    const updated = await rig.store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: FOLDER_LOCATION.workspaceId,
        toWorkspaceId: MIGRATED_LOCATION.workspaceId,
        toWorkspaceKind: MIGRATED_LOCATION.workspaceKind,
        executionHostId: 'local',
        toWslDistro: null
      }
    ])
    expect(updated).toEqual([SESSION])
    rig.host.tabs.rekeyWorkspaceLocations(updated)

    expect(rig.host.hasSession(SESSION)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(SESSION)).toBe(false)
    expect(desktop.events.some((event) => event.type === 'status')).toBe(false)
    const desktopMove = desktop.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> =>
        event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
    )
    expect(desktopMove?.chatPlaces).toEqual({
      workspaces: [MIGRATED_LOCATION.workspaceId],
      positions: [[0, expect.any(Number)]]
    })
    expect(mobile.events.every((event) => !('chatPlaces' in event))).toBe(true)

    places.applyEvent(desktopMove!, {
      firstNamingForSubscription: false,
      allowPlaces: true,
      onChangedId: (id) => changedIds.push(id)
    })
    expect(changedIds).toEqual([SESSION])
    const movedPlace = places.getSnapshot().places.get(SESSION)
    expect(movedPlace && places.getSnapshot().workspaces[movedPlace.workspaceIndex]).toBe(
      MIGRATED_LOCATION.workspaceId
    )

    // Reconnect replays recent close notice without deleting the closed chat's place.
    desktop.close()
    mobile.close()
    const afterCloseReconnect = await openStatusStream({ clientKind: 'runtime' })
    const replayedClosed = afterCloseReconnect.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'removed' }> =>
        event.type === 'removed'
    )
    expect(replayedClosed?.sessionIds).toContain(SESSION)
    expect(replayedClosed?.deletedSessionIds).toBeUndefined()
    afterCloseReconnect.close()

    // Real deletion forgets the record first, then removes status: replay carries deletedSessionIds and empty initial replacement.
    await rig.store.forgetChat({ chatId: SESSION, sessionIds: [SESSION], conversations: () => [] })
    rig.host.mutations.removeStatus([{ sessionId: SESSION, agent: 'codex' }])
    const afterDeleteReconnect = await openStatusStream({ clientKind: 'runtime' })
    const emptyInitial = afterDeleteReconnect.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> =>
        event.type === 'snapshot' && event.namingActiveSessionIds !== undefined
    )
    expect(emptyInitial?.chatPlaces).toEqual({
      workspaces: [],
      positions: [],
      replace: true
    })
    const replayedDelete = afterDeleteReconnect.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'removed' }> =>
        event.type === 'removed'
    )
    expect(replayedDelete?.deletedSessionIds).toEqual([SESSION])
    const mobileAfterDelete = await openStatusStream({ clientKind: 'mobile' })
    const mobileRemoved = mobileAfterDelete.events.find(
      (event): event is Extract<AgentSessionStatusEvent, { type: 'removed' }> =>
        event.type === 'removed'
    )
    expect(mobileRemoved?.deletedSessionIds).toBeUndefined()
    afterDeleteReconnect.close()
    mobileAfterDelete.close()
  })
})
