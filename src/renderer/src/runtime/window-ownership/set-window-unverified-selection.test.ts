// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../../shared/worktree/types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { installSetWindowSelectionSync } from './set-window-selection-sync'

const initialStoreState = useAppStore.getState()
const unsubs: (() => void)[] = []

afterEach(() => {
  for (const unsub of unsubs.splice(0)) {
    unsub()
  }
  useAppStore.setState(initialStoreState, true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  vi.unstubAllGlobals()
})

it('picks the most recently visited workspace of a project window only once it is listed', () => {
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win', windowKind: 'project' } } })
  const row = (name: string, fields: Partial<Worktree> = {}): Worktree =>
    makeWorktree({
      id: `repo::/repo/${name}`,
      repoId: 'repo',
      path: `/repo/${name}`,
      hostId: LOCAL_EXECUTION_HOST_ID,
      ...fields
    })
  const gone = row('gone', { unverified: true })
  const kept = row('kept', { unverified: true })
  useAppStore.setState({
    workspaceSessionReady: true,
    lastVisitedAtByWorktreeId: { [gone.id]: 2, [kept.id]: 1 },
    worktreesByRepo: { repo: [gone, kept] }
  })
  setWindowOwnershipSnapshot(
    {
      claims: [
        {
          windowKey: 'win',
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, gone.id)]: 'win',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, kept.id)]: 'win'
      }
    },
    { hydrated: true }
  )

  installSetWindowSelectionSync(unsubs)
  expect(useAppStore.getState().activeWorktreeId).toBeNull()

  useAppStore.setState({ worktreesByRepo: { repo: [row('kept')] } })
  expect(useAppStore.getState().activeWorktreeId).toBe(kept.id)
})
