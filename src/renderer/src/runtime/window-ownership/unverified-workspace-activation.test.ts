// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../../shared/worktree/types'
import { pickActiveWorktreeSuccessor } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { installSetWindowSelectionSync } from './set-window-selection-sync'
import { createOwnerWindowAgentLaunchHandler } from './window-ownership-agent-launch-listener'
import { installWindowOwnershipSelectionSync } from './window-ownership-selection-sync'

const hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const repoId = TEST_REPO.id
const row = (name: string, unverified?: true): Worktree =>
  makeWorktree({
    id: `${repoId}::/repo1/${name}`,
    repoId,
    path: `/repo1/${name}`,
    hostId,
    ...(unverified ? { unverified } : {})
  })
const active = row('active')
const unchecked = row('unchecked', true)
const checked = row('checked')
const initialStoreState = useAppStore.getState()
const unsubs: (() => void)[] = []

const ownership = (
  windowKey: string,
  owned: readonly Worktree[],
  claims: WindowClaim[] = []
): WindowOwnershipSnapshot => ({
  claims: [{ windowKey, claims }],
  ownerByWorkspace: {
    [workspaceIdentityOf(hostId, active.id)]: 'win-other',
    ...Object.fromEntries(owned.map((w) => [workspaceIdentityOf(hostId, w.id), windowKey]))
  }
})

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({
    repos: [TEST_REPO],
    workspaceSessionReady: true,
    activeView: 'terminal',
    // The unchecked row is the one a pick by recency would take.
    lastVisitedAtByWorktreeId: { [active.id]: 3, [unchecked.id]: 2, [checked.id]: 1 }
  })
})

afterEach(() => {
  for (const unsub of unsubs.splice(0)) {
    unsub()
  }
  useAppStore.setState(initialStoreState, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['main', installWindowOwnershipSelectionSync, []],
  ['project', installSetWindowSelectionSync, [{ kind: 'project' as const, hostId, repoId }]]
])(
  'a %s window never moves on to an unchecked workspace by itself',
  (windowKind, install, claims) => {
    const windowKey = windowKind === 'main' ? 'main' : 'win-project'
    vi.stubGlobal('window', { api: { ownership: { windowKey, windowKind }, gh: {} } })
    const leaveActive = (rows: Worktree[]) => {
      useAppStore.setState({
        worktreesByRepo: { [repoId]: rows },
        activeWorktreeId: active.id,
        activeWorkspaceExecutionHostId: hostId
      })
      setWindowOwnershipSnapshot(ownership(windowKey, rows.slice(1), claims), { hydrated: true })
      install(unsubs)
      return useAppStore.getState().activeWorktreeId
    }
    expect(leaveActive([active, unchecked])).toBeNull()
    expect(leaveActive([active, unchecked, checked])).toBe(checked.id)
  }
)

it('deleting the active workspace never moves on to an unchecked one', () => {
  const removed = { id: active.id, hostId, repoId, ownerHostIds: [hostId] }
  const pick = (rows: Worktree[]) => {
    useAppStore.setState({ worktreesByRepo: { [repoId]: rows } })
    return pickActiveWorktreeSuccessor(useAppStore.getState(), removed, new Set())
  }
  expect(pick([unchecked])).toBeNull()
  expect(pick([unchecked, checked])?.id).toBe(checked.id)
})

it('refuses a routed launch into a workspace whose check failed', async () => {
  const listDetected = vi.fn(() => Promise.reject(new Error('git unavailable')))
  vi.stubGlobal('window', {
    api: { ownership: { windowKey: 'main', windowKind: 'main' }, worktrees: { listDetected } }
  })
  useAppStore.setState({ worktreesByRepo: { [repoId]: [unchecked] } })
  const snapshot = ownership('main', [unchecked])
  setWindowOwnershipSnapshot(snapshot, { hydrated: true })
  const replyLaunchAgentResult = vi.fn()
  const handler = createOwnerWindowAgentLaunchHandler({
    get: async () => snapshot,
    replyLaunchAgentResult
  })

  await handler.handle({
    requestId: 'launch',
    workspace: { hostId, workspaceKey: unchecked.id },
    payload: { kind: 'worktree-creation-prepare', creationId: 'creation', repoId }
  })
  expect(listDetected).toHaveBeenCalledTimes(1)
  expect(replyLaunchAgentResult).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: 'launch', ok: false, code: 'launch_failed' })
  )
})
