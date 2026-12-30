import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusStructuredSessionSubject } from '#shared/agent-status/contracts/agent-status-subject'
import type { StructuredAgentSessionStatusSink } from '../../observations/structured-agent-session-status-ownership'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from '../../../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import { RuntimeSubscriptionRegistry } from '../../../../runtime/client/runtime-subscription-registry'
import type { RpcContext } from '../../../../runtime/rpc/core'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import { syncStructuredSessionLocationFromStore } from '../structured-agent-session-host-tabs'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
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

/** `agentSession.subscribeStatus` as a desktop or phone reader receives it. */
async function openStatusStream(connectionId: string, clientKind: 'mobile' | 'runtime') {
  const events: AgentSessionStatusEvent[] = []
  const ctx = {
    runtime: {
      parts: {
        chats: { restoreStructuredAgentSessionTabs: () => undefined },
        events: { subscriptions: new RuntimeSubscriptionRegistry() },
        bots: { records: { list: () => [] } }
      }
    },
    connectionId,
    clientKind,
    clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
  }
  await STRUCTURED_AGENT_SESSION_STATUS_METHODS[0]!.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: subscribeStatus takes null params.
    null as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields this stream reads.
    ctx as unknown as RpcContext,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this stream emits only status events.
    (event) => events.push(event as AgentSessionStatusEvent)
  )
  return events
}

/** Each chat's workspace, or null, as the naming frames last gave it. */
function sentPlaces(events: readonly AgentSessionStatusEvent[]): Record<string, string | null> {
  const places: Record<string, string | null> = {}
  for (const event of events) {
    if (event.type === 'snapshot' && event.chatPlaces) {
      const { workspaces, positions } = event.chatPlaces
      event.conversationNames?.forEach(({ sessionId }, i) => {
        places[sessionId] = workspaces[positions[i * 2]!] ?? null
      })
    }
  }
  return places
}

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
})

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

  it('tells an open reader the same chat places as a new one when a chat starts, moves closed and is deleted', async () => {
    const STARTED = 'session-started-later'
    rig = await createQueuedMessageTestRig({
      restartable: true,
      linksOnOpen: true,
      location: FOLDER_LOCATION
    })
    setStructuredAgentSessionHost(rig.host)
    const desktop = await openStatusStream('desktop', 'runtime')
    const phone = await openStatusStream('phone', 'mobile')

    await rig.host.create(QUEUED_RIG_CALLER, createTestParams(undefined, {}, STARTED))
    expect(sentPlaces(await openStatusStream('before-start', 'runtime'))[STARTED]).toBeNull()
    expect(sentPlaces(desktop)[STARTED] ?? null).toBeNull()
    await rig.workingSend({ sessionId: STARTED })
    const { workspaceId } = rig.store.getConversation(STARTED)!.location
    expect(sentPlaces(await openStatusStream('after-start', 'runtime'))[STARTED]).toBe(workspaceId)
    expect(sentPlaces(desktop)[STARTED]).toBe(workspaceId)
    // Phones place no chats, so only their opening frame is a naming one.
    expect(phone.filter((e) => 'namingActiveSessionIds' in e)).toHaveLength(1)

    await rig.host.tabs.setSessionTabVisibility(SESSION, false)
    await rig.host.close(SESSION, 'user-close')
    desktop.length = 0
    const moved = await rig.store.rekeyWorkspaceLocations([
      {
        fromWorkspaceId: FOLDER_LOCATION.workspaceId,
        toWorkspaceId: MIGRATED_LOCATION.workspaceId,
        toWorkspaceKind: MIGRATED_LOCATION.workspaceKind,
        executionHostId: 'local',
        toWslDistro: null
      }
    ])
    rig.host.tabs.rekeyWorkspaceLocations(moved)
    expect(sentPlaces(desktop)).toEqual({ [SESSION]: MIGRATED_LOCATION.workspaceId })
    expect(desktop.map(({ type }) => type)).toEqual(['snapshot'])

    // The replayed removal says whether the chat was closed or deleted.
    expect(await openStatusStream('after-close', 'runtime')).toContainEqual({
      type: 'removed',
      sessionIds: [SESSION]
    })
    await rig.store.forgetChat({ chatId: SESSION, sessionIds: [SESSION], conversations: () => [] })
    rig.host.mutations.removeStatus([{ sessionId: SESSION, agent: 'codex' }])
    const afterDelete = await openStatusStream('after-delete', 'runtime')
    expect(afterDelete).toContainEqual({
      type: 'removed',
      sessionIds: [SESSION],
      deletedSessionIds: [SESSION]
    })
    expect(sentPlaces(afterDelete)).not.toHaveProperty(SESSION)
    expect(JSON.stringify(phone)).not.toMatch(/chatPlaces|deletedSessionIds/)
  })
})
