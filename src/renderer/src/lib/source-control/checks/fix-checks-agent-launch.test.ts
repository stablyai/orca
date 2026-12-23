import { afterEach, expect, it, vi } from 'vitest'
import {
  getWindowOwnershipSnapshot,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import type { OwnershipAgentLaunchRequest } from '../../../../../shared/window-ownership/window-ownership-contracts'
import { startFixChecksAgent } from './fix-checks-agent-launch'

const initial = useAppStore.getState()
const ownership = getWindowOwnershipSnapshot()
afterEach(() => {
  vi.unstubAllGlobals()
  setWindowOwnershipSnapshot(ownership)
  useAppStore.setState(initial, true)
})

it('routes ID-only Fix checks to the selected paired workspace even when its local twin is first', async () => {
  const id = 'repo::/src'
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        makeWorktree({ id, repoId: 'repo', hostId: 'local' }),
        makeWorktree({
          id,
          repoId: 'repo',
          hostId: 'runtime:paired',
          runtimeOwnerEnvironmentId: 'paired'
        })
      ]
    },
    activeWorktreeId: id,
    activeWorkspaceExecutionHostId: 'runtime:paired'
  })
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: {
      [workspaceIdentityOf('local', id)]: 'local-window',
      [workspaceIdentityOf('runtime:paired', id)]: 'paired-window'
    }
  })
  const destinations: string[] = []
  const launchAgent = async ({ workspace }: OwnershipAgentLaunchRequest) => {
    destinations.push(workspace.hostId)
    return { ok: true }
  }
  vi.stubGlobal('window', { api: { ownership: { launchAgent } } })
  await startFixChecksAgent({
    worktreeId: id,
    repoId: 'repo',
    basePrompt: 'Fix lint',
    launchSource: 'task_page'
  })
  expect(destinations).toEqual(['runtime:paired'])
})
