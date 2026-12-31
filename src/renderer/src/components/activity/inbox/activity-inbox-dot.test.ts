import { beforeEach, expect, it, vi } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  getRuntimeEnvironmentConnectionGeneration
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { getEnvironmentSshStateGeneration } from '@/store/slices/ssh/runtime-environment-ssh'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import { structuredTabPaneKey } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { buildActivityEvents } from '../events/activity-event-builder'
import {
  createOrphanedActivityRowCheck,
  isOrphanedActivityAgentRow
} from '../events/activity-orphaned-chat'
import { countActivityUnread } from '../events/useActivityUnreadCount'
import {
  activityEventsArgsFromStoreData,
  selectAllAgentPaneThreadStoreData
} from '../threads/use-agent-pane-thread-store-data'
import { readActivityInboxAttention } from './use-activity-inbox-dot'

const START = 1_700_000_000_000
const ENVIRONMENT = 'env-1'
const HOST = toRuntimeExecutionHostId(ENVIRONMENT)
const WORKTREE = `${TEST_REPO.id}::/repo1/deleted`
const TAB = makeStructuredChatTab({
  id: 'chat-tab',
  entityId: 'session-1',
  worktreeId: WORKTREE,
  executionHostId: HOST
})
const CHAT = structuredTabPaneKey({ ...TAB, contentType: 'agent-session' })

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  return () => vi.useRealTimers()
})

function report(state: 'done' | 'waiting', at: number): void {
  vi.setSystemTime(at)
  useAppStore
    .getState()
    .setAgentStatus(
      CHAT,
      { state, prompt: 'task', agentType: 'codex' },
      'Codex',
      { updatedAt: at, stateStartedAt: at },
      { worktreeId: WORKTREE }
    )
}

function shown(now: number) {
  const state = useAppStore.getState()
  const { events } = buildActivityEvents(
    activityEventsArgsFromStoreData(selectAllAgentPaneThreadStoreData(state), new Map(), now)
  )
  return {
    listed: events.length,
    dot: readActivityInboxAttention(state),
    unread: countActivityUnread({
      ...state,
      isOrphanedRow: (id, entry) => isOrphanedActivityAgentRow(state, id, entry)
    })
  }
}

it('lights the dot and the badge only for chats of a deleted checkout that the list shows', () => {
  const runtime = publicRuntimeEnvironment({ id: ENVIRONMENT, pairingRevision: 1 })
  useAppStore.setState({
    repos: [{ ...TEST_REPO, executionHostId: HOST }],
    runtimeEnvironments: [runtime],
    unifiedTabsByWorktree: { [WORKTREE]: [TAB] }
  })
  report('done', START)
  // The catalog has not loaded, so nothing proves the checkout is gone.
  expect(shown(START)).toEqual({ listed: 1, dot: true, unread: 1 })

  useAppStore.setState({
    detectedWorktreesByRepo: {
      [TEST_REPO.id]: {
        repoId: TEST_REPO.id,
        authoritative: true,
        source: 'git',
        worktrees: []
      }
    },
    worktreeCatalogAuthorityByRepoHost: {
      [worktreeCatalogVersionKey(TEST_REPO.id, HOST)]: {
        executionHostId: HOST,
        runtimeAuthority: {
          environmentId: ENVIRONMENT,
          connectionGeneration: getEnvironmentSshStateGeneration(ENVIRONMENT),
          runtimeConnectionGeneration: getRuntimeEnvironmentConnectionGeneration(ENVIRONMENT)
        },
        pairingRevision: 1
      }
    }
  })
  expect(shown(START)).toEqual({ listed: 0, dot: false, unread: 0 })

  report('waiting', START + 1)
  expect(readActivityInboxAttention(useAppStore.getState())).toBe(true)
  report('done', START + 2)
  expect(readActivityInboxAttention(useAppStore.getState())).toBe(false)

  // A reconnect writes nothing to the store, yet the old listing stops proving absence.
  const check = createOrphanedActivityRowCheck()
  const state = useAppStore.getState()
  const entry = state.agentStatusByPaneKey.get(CHAT)
  expect(entry && check.startScan(state)(WORKTREE, entry)).toBe(true)
  const scanned = check.revision(state)
  advanceRuntimeEnvironmentConnectionGeneration(ENVIRONMENT)
  expect(check.revision(state)).not.toBe(scanned)
  // The question and both outcomes.
  expect(shown(START + 2)).toEqual({ listed: 3, dot: true, unread: 3 })
})

it("never opens a local agent's row on another host's copy of the worktree", () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const id = `${TEST_REPO.id}::/repo1/twin`
  const copy = makeWorktree({ id, repoId: TEST_REPO.id, hostId: 'ssh:box' })
  const local = { ...TEST_REPO }
  const remote = { ...TEST_REPO, connectionId: 'box' }
  useAppStore.setState({
    repos: [local, remote],
    worktreesByRepo: { [TEST_REPO.id]: [copy] },
    tabsByWorktree: { [id]: [makeTab({ id: 'tab', worktreeId: id })] }
  })
  useAppStore
    .getState()
    .setAgentStatus(
      'tab:11111111-1111-4111-8111-111111111111',
      { state: 'done', prompt: 'task', agentType: 'codex' },
      'Codex',
      { updatedAt: START, stateStartedAt: START },
      { worktreeId: id, connectionId: null }
    )
  const rowHost = () =>
    buildActivityEvents(
      activityEventsArgsFromStoreData(
        selectAllAgentPaneThreadStoreData(useAppStore.getState()),
        new Map(),
        START
      )
    ).events[0]?.worktree.hostId

  expect(rowHost()).toBe('local')
  // With no local copy of the repo, a null connection is no proof the row is local.
  useAppStore.setState({ repos: [remote] })
  expect(rowHost()).toBe('ssh:box')
})
