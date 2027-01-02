import { expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
  vi.stubGlobal('window', { api: { gh: { enqueuePRRefresh: async () => {} } } })
})
vi.mock('@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts', () => ({
  resolveDefaultAgentForWorktreeNewTab: async () => 'gemini'
}))

import { useAppStore } from '@/store'
import { explainCommitWithDefaultAgent } from './explain-commit-with-agent'

const CHILD = 'child::C:\\work\\child'
const FOLDER = 'folder:f1'

// Catches an agent started on the wrong side of a PC: a native Windows folder holding a WSL repository.
it('starts the agent in a WSL repository’s own workspace and shows it, not in the folder', async () => {
  const repo = {
    id: 'child',
    path: 'C:\\work\\child',
    projectGroupId: 'g',
    executionHostId: 'local'
  }
  const wsl = { kind: 'wsl', distro: 'Ubuntu' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these fields.
  useAppStore.setState({
    activeWorktreeId: FOLDER,
    repos: [repo],
    projects: [{ id: 'child', sourceRepoIds: ['child'], localWindowsRuntimePreference: wsl }],
    projectGroups: [{ id: 'g', parentGroupId: null, executionHostId: 'local' }],
    folderWorkspaces: [
      {
        id: 'f1',
        projectGroupId: 'g',
        name: 'work',
        folderPath: 'C:\\work',
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      child: [
        { id: CHILD, repoId: 'child', path: 'C:\\work\\child', branch: 'main', hostId: 'local' }
      ]
    },
    detectedAgentIds: ['gemini'],
    localDetectedAgentIdsByContext: { host: ['gemini'], 'child:wsl:Ubuntu': ['gemini'] }
  } as never)

  await explainCommitWithDefaultAgent(CHILD, {
    id: 'abc',
    parentIds: [],
    subject: 'change',
    message: 'change'
  })

  const { tabsByWorktree, activeWorktreeId } = useAppStore.getState()
  expect(tabsByWorktree[FOLDER] ?? []).toEqual([])
  expect(tabsByWorktree[CHILD]?.map((tab) => tab.launchAgent)).toEqual(['gemini'])
  expect(activeWorktreeId).toBe(CHILD)
})
