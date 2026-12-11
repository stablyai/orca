import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusStructuredSessionSubject } from '../../../../../shared/agent-status/contracts/agent-status-subject'
import type { StructuredAgentSessionStatusSink } from '../../observations/structured-agent-session-status-ownership'
import {
  rekeyHostWorkspaceLocations,
  syncStructuredSessionLocationFromStore
} from '../structured-agent-session-host-tabs'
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

function createSinkRecorder(): {
  calls: SinkCall[]
  sink: StructuredAgentSessionStatusSink
} {
  const calls: SinkCall[] = []
  return {
    calls,
    sink: {
      publish: (_summary, subject) => {
        calls.push({
          op: 'publish',
          workspaceId: subject.workspaceId,
          workspaceKind: subject.workspaceKind
        })
      },
      forget: (subject) => {
        calls.push({
          op: 'forget',
          workspaceId: subject.workspaceId,
          workspaceKind: subject.workspaceKind
        })
      }
    }
  }
}

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

describe('rekeyHostWorkspaceLocations', () => {
  it('updates live session location, journal identity, status sink, and subscribers without detaching', async () => {
    const recorder = createSinkRecorder()
    rig = await createQueuedMessageTestRig({
      location: FOLDER_LOCATION,
      hostDeps: { statusSink: recorder.sink }
    })
    const events: AgentSessionStatusSummary[] = []
    rig.host.subscribeStatus({
      id: 'live-listener',
      emit: (event: AgentSessionStatusEvent) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          events.push(event.session)
        }
      }
    })
    await rig.host.setSessionTabVisibility(SESSION, true)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'done')

    await eventually(() =>
      expect(
        recorder.calls.some(
          (call) => call.op === 'publish' && call.workspaceId === FOLDER_LOCATION.workspaceId
        )
      ).toBe(true)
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
    rekeyHostWorkspaceLocations(rig.host, updated)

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
      expect(events.some((entry) => entry.workspaceId === MIGRATED_LOCATION.workspaceId)).toBe(true)
    )
  })

  it('rekeys seeded at-rest session status without loading or attaching the session', async () => {
    const recorder = createSinkRecorder()
    rig = await createQueuedMessageTestRig({
      restartable: true,
      location: FOLDER_LOCATION,
      hostDeps: { statusSink: recorder.sink }
    })
    await rig.host.setSessionTabVisibility(SESSION, true)
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'done')
    await eventually(() =>
      expect(
        recorder.calls.some(
          (call) => call.op === 'publish' && call.workspaceId === FOLDER_LOCATION.workspaceId
        )
      ).toBe(true)
    )
    await rig.restartHostProcess()
    expect(rig.host.hasSession(SESSION)).toBe(false)
    await rig.store.updateRecord(SESSION, {
      kind: 'last-turn',
      lastTurn: { state: 'settled', at: NOW, outcome: 'success', prompt: 'hi', reply: 'hello' }
    })
    expect(rig.store.getConversation(SESSION)?.lastTurn).toBeDefined()

    recorder.calls.length = 0
    const events: AgentSessionStatusSummary[] = []
    rig.host.subscribeStatus({
      id: 'at-rest-listener',
      emit: (event: AgentSessionStatusEvent) => {
        if (event.type === 'status' && event.session.sessionId === SESSION) {
          events.push(event.session)
        }
      }
    })
    await rig.host.seedSessionTabs([SESSION])
    expect(recorder.calls).toContainEqual({
      op: 'publish',
      workspaceId: FOLDER_LOCATION.workspaceId,
      workspaceKind: 'folder'
    })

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
    rekeyHostWorkspaceLocations(rig.host, updated)

    expect(rig.host.hasSession(SESSION)).toBe(false)
    expect(recorder.calls).toEqual([
      { op: 'forget', workspaceId: FOLDER_LOCATION.workspaceId, workspaceKind: 'folder' },
      { op: 'publish', workspaceId: MIGRATED_LOCATION.workspaceId, workspaceKind: 'git-worktree' }
    ])
    expect(events).toHaveLength(1)
    expect(events[0]?.workspaceId).toBe(MIGRATED_LOCATION.workspaceId)

    let snapshotWorkspaceId: string | undefined
    const unsubLate = rig.host.subscribeStatus({
      id: 'late-subscriber',
      emit: (event: AgentSessionStatusEvent) => {
        if (event.type === 'snapshot') {
          snapshotWorkspaceId = event.sessions.find((s) => s.sessionId === SESSION)?.workspaceId
        }
      }
    })
    unsubLate()
    expect(snapshotWorkspaceId).toBe(MIGRATED_LOCATION.workspaceId)
  })

  it('refreshes an already-opened session handle to the store location on adoption sync', async () => {
    const recorder = createSinkRecorder()
    rig = await createQueuedMessageTestRig({
      location: FOLDER_LOCATION,
      hostDeps: { statusSink: recorder.sink }
    })
    const staleOpened = await rig.host.conversation(SESSION)
    expect(staleOpened.params.location).toEqual(FOLDER_LOCATION)
    expect(staleOpened.journal.identity.workspaceId).toBe(FOLDER_LOCATION.workspaceId)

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

    syncStructuredSessionLocationFromStore(rig.store, SESSION, staleOpened)
    expect(staleOpened.params.location).toEqual(MIGRATED_LOCATION)
    expect(staleOpened.journal.identity.workspaceId).toBe(MIGRATED_LOCATION.workspaceId)
  })
})
