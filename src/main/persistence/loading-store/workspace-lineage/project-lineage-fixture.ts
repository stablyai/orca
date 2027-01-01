import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { WorktreeLineage } from '#shared/worktree/lineage-types'
import { makeProject, makeRepo, testState, writeDataFile } from '../../persistence-test-harness'

const child = 'repo-a::/workspace/child'
const foreign = 'repo-b::/workspace/parent'
const sibling = 'repo-c::/workspace/sibling'
const edge = (id: string, parent: string): WorktreeLineage => ({
  worktreeId: id,
  worktreeInstanceId: id,
  parentWorktreeId: parent,
  parentWorktreeInstanceId: parent,
  origin: 'manual',
  capture: { source: 'manual-action', confidence: 'explicit' },
  createdAt: 1
})
function seed(
  links: Record<string, WorktreeLineage> = { [child]: edge(child, foreign) },
  thirdInB = false
) {
  const defaults = getDefaultPersistedState(testState.dir)
  writeDataFile({
    ...defaults,
    repos: ['a', 'b', 'c'].map((id) =>
      makeRepo({
        id: `repo-${id}`,
        path: `/repos/${id}`,
        upstream: {
          owner: 'example',
          repo: id === 'b' || (id === 'c' && thirdInB) ? 'project-b' : 'project-a'
        }
      })
    ),
    projects: [
      makeProject({
        id: 'github:example/project-a',
        sourceRepoIds: thirdInB ? ['repo-a'] : ['repo-a', 'repo-c']
      }),
      makeProject({
        id: 'github:example/project-b',
        sourceRepoIds: thirdInB ? ['repo-b', 'repo-c'] : ['repo-b']
      })
    ],
    projectHostSetups: ['a', 'b', 'c'].map((id) => ({
      hostId: 'local',
      displayName: 'Project',
      setupState: 'ready',
      setupMethod: 'imported-existing-folder',
      createdAt: 1,
      updatedAt: 1,
      id: `repo-${id}`,
      repoId: `repo-${id}`,
      projectId:
        id === 'b' || (id === 'c' && thirdInB)
          ? 'github:example/project-b'
          : 'github:example/project-a',
      path: `/repos/${id}`
    })),
    worktreeMeta: Object.fromEntries(
      [
        [child, 'a'],
        [foreign, 'b'],
        [sibling, 'c']
      ].map(([id, repo]) => [
        id,
        {
          instanceId: id,
          hostId: 'local',
          projectId:
            repo === 'b' || (repo === 'c' && thirdInB)
              ? 'github:example/project-b'
              : 'github:example/project-a',
          projectHostSetupId: `repo-${repo}`,
          comment: 'original'
        }
      ])
    ),
    worktreeLineageById: links,
    workspaceLineageByChildKey: Object.fromEntries(
      Object.entries(links).map(([id, row]) => [
        `worktree:${id}`,
        {
          childWorkspaceKey: `worktree:${id}`,
          childInstanceId: id,
          parentWorkspaceKey: `worktree:${row.parentWorktreeId}`,
          parentInstanceId: row.parentWorktreeInstanceId,
          origin: row.origin,
          capture: row.capture,
          createdAt: row.createdAt
        }
      ])
    ),
    settings: { ...defaults.settings, workspaceLineagePolicy: 'same-project' }
  })
}

export { child, foreign, sibling, edge, seed }
