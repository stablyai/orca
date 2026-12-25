import { afterEach, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  sealStructuredSessionChild,
  withoutCallerIdentity
} from '../../runtime/agent-session/environment/structured-session-child-env'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_LOCATION,
  HOST_TEST_THREAD as threadId
} from '../agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { rekeyAgentSessionRecordWorkspaces } from '../../runtime/agent-session/records/agent-session-workspace-rekey'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { queueSelfMove } from './queue-self-move'

let rig: QueuedMessageTestRig
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
})

it.each(['codex', 'claude'] as const)(
  'moves the calling %s chat after the turn and preserves its history across restart',
  async (agent) => {
    rig = await createQueuedMessageTestRig({
      restartable: true,
      ...(agent === 'claude' ? { agent } : {})
    })
    const { host, store } = rig
    setStructuredAgentSessionHost(host)
    await host.setSessionTabVisibility(sessionId, true)
    const first = await rig.workingSend()
    await rig.settleAccepted(first, 'working')
    const turnId = `turn-of-${first}`
    const identity =
      agent === 'claude'
        ? ({ provider: 'claude', sessionId: threadId, uuid: turnId } as const)
        : ({ provider: 'codex', threadId, turnId, ordinal: 0 } as const)
    const turn = { kind: 'turn', turnId, userItemId: agentJournalSubmissionKey(first) } as const
    const write = async (state: 'running' | 'completed') => {
      rig
        .providerEvents()
        .appendItem(
          identity,
          { ...turn, state, ...(state === 'completed' ? { outcome: 'success' as const } : {}) },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await host.flushStreamedEvents(sessionId)
    }
    await write('running')
    await store.pinLaunchDirectory(sessionId, '/old')
    const target = {
      ...HOST_TEST_LOCATION,
      workspaceId: 'folder:destination',
      workspaceKind: 'folder' as const
    }
    const opened: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the workspace catalog and window callbacks are replaced; host, lease and SQLite journal are real.
    const runtime = {
      bots: { list: () => [] },
      chatTabPersonOf: () => 'owner',
      chatTabPeople: () => ['owner'],
      resolveStructuredAgentSessionLocation: async () => target,
      prepareStructuredAgentSessionRevealWorkspace: async () => ({
        current: () => true,
        check: () => {},
        release: () => {}
      }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      removeCapturedStructuredSessionSavedTabs: () => {},
      closeChatTabs: async () => ({ hostList: true }),
      publishStructuredAgentSessionTab: async (input: { workspaceId: string }) => {
        opened.push(input.workspaceId)
      }
    } as unknown as OrcaRuntimeService
    const child = (id: string) =>
      sealStructuredSessionChild({
        sessionId: id,
        spawnToken: 'spawn-1',
        env: {},
        inheritedEnvToDelete: []
      })
    const own = child(sessionId)
    expect(withoutCallerIdentity(own.env, []).env.ORCA_CHAT_MOVE_GRANT).toBeUndefined()
    const request = {
      sessionId,
      worktree: 'name:destination',
      grant: own.commandEnv.ORCA_CHAT_MOVE_GRANT!
    }
    await expect(
      queueSelfMove(runtime, {
        ...request,
        grant: child('another-chat').commandEnv.ORCA_CHAT_MOVE_GRANT!
      })
    ).rejects.toThrow()
    expect(await queueSelfMove(runtime, request)).toEqual({
      outcome: 'queued',
      workspaceId: target.workspaceId
    })
    expect(store.getRecord(sessionId)?.location).toEqual(HOST_TEST_LOCATION)
    await write('completed')
    await eventually(() => expect(opened).toEqual([target.workspaceId]))
    await rig.crashRestartHostFromDisk()
    const moved = rig.store.getRecord(sessionId)!
    expect(moved.location).toEqual(target)
    expect(rig.store.listWorkspaceSessions(target).sessionIds).toEqual([sessionId])
    expect(rig.store.listWorkspaceSessions(HOST_TEST_LOCATION).sessionIds).toEqual([])
    expect(moved.providerHandleChain.at(-1)?.handle.nativeId).toBe(threadId)
    expect(
      await resolveAgentSessionLaunchDirectory(
        {
          store: rig.store,
          resolveWorkspacePath: async (id) => (id === target.workspaceId ? '/new' : '/old')
        },
        moved
      )
    ).toBe('/new')
    const history = await rig.host.history({ sessionId, direction: 'tail' })
    expect(
      history.ok &&
        history.page.items.some((item) => item.body.kind === 'message' && item.body.role === 'user')
    ).toBe(true)
  }
)

it('leaves an idle sibling in the source workspace and rejects a superseded lease', () => {
  const make = (id: string) =>
    agentSessionRecordFixture({ sessionId: id, location: HOST_TEST_LOCATION })
  const sibling = make('other')
  const original = make(sessionId)
  const records = new Map([
    [sessionId, original],
    ['other', sibling]
  ])
  const move = (fence: number) =>
    rekeyAgentSessionRecordWorkspaces(records, [
      {
        fromWorkspaceId: 'workspace-1',
        toWorkspaceId: 'folder:target',
        toWorkspaceKind: 'folder',
        selfMove: { sessionId, fence, at: 10 }
      }
    ])
  expect(move(2)).toEqual([])
  expect(move(1)).toEqual([
    { sessionId, fromWorkspaceId: 'workspace-1', toWorkspaceId: 'folder:target' }
  ])
  expect(records.get('other')).toBe(sibling)
})
