import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { resolveProjectPrimaryMembersForWorktree } from '../../../runtime/workspaces/task-folder/project-worktree-companion-members'
import {
  closeTestStores,
  createStore,
  dataFile,
  makeRepo,
  readPersistedState,
  testState,
  writePersistedStateJson
} from '../../persistence-test-harness'

const WORKSPACE = 'kept::/w/kept'

const sessionWithOrphanEditorTab = {
  ...getDefaultWorkspaceSession(),
  unifiedTabs: {
    [WORKSPACE]: [
      {
        id: 'orphan',
        entityId: '/w/kept/a.ts',
        groupId: 'group',
        worktreeId: WORKSPACE,
        contentType: 'editor',
        label: 'a.ts',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  }
}

it('saves a project created after a load repair and a repo removal', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-load-repair-'))
  try {
    writePersistedStateJson(
      dataFile(),
      JSON.stringify({
        repos: [
          makeRepo({ id: 'removed', path: '/w/removed', displayName: 'removed' }),
          makeRepo({ id: 'kept', path: '/w/kept', displayName: 'kept' })
        ],
        workspaceSession: sessionWithOrphanEditorTab
      })
    )
    const store = createStore()
    expect(store.getWorkspaceSession().unifiedTabs?.[WORKSPACE] ?? []).toEqual([])

    store.removeProjectForHost({ id: 'removed', executionHostId: LOCAL_EXECUTION_HOST_ID })
    store.parts.projects.createProject({ displayName: 'created' })
    store.flushOrThrow()

    expect(store.getRepos().map((repo) => repo.id)).toEqual(['kept'])
    const saved = readPersistedState()
    expect(saved.repos.map((repo) => repo.id)).toEqual(['kept'])
    expect(saved.projects.map((project) => project.displayName)).toEqual(['kept', 'created'])
  } finally {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

it('keeps the path of a removed repo in the projects that contain it', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-removed-member-'))
  try {
    const store = createStore()
    store.addRepo(makeRepo({ id: 'app', path: '/w/app', displayName: 'app' }))
    store.addRepo(
      makeRepo({ id: 'lib', path: '/w/lib', displayName: 'lib', worktreeBaseRef: 'origin/dev' })
    )
    const appProject = store.getProjects().find((entry) => entry.sourceRepoIds.includes('app'))!
    store.updateProject(appProject.id, {
      members: [
        { id: 'm-app', displayName: 'app', kind: 'git', repoId: 'app' },
        { id: 'm-lib', displayName: 'lib', kind: 'git', repoId: 'lib' }
      ]
    })
    const editedAt = store
      .getProjects()
      .find((entry) => entry.id === appProject.id)?.configUpdatedAt
    expect(editedAt).toBeGreaterThan(0)

    store.removeProjectForHost({ id: 'lib', executionHostId: LOCAL_EXECUTION_HOST_ID })
    store.flushOrThrow()
    await closeTestStores()

    const reopened = createStore()
    const plan = resolveProjectPrimaryMembersForWorktree(reopened, reopened.getRepo('app')!)
    expect(plan?.companions).toEqual([
      {
        memberId: 'm-lib',
        displayName: 'lib',
        kind: 'git',
        sourcePath: '/w/lib',
        defaultBaseBranch: 'origin/dev',
        segment: 'lib'
      }
    ])
    expect(
      reopened.getProjects().find((entry) => entry.id === appProject.id)?.configUpdatedAt
    ).toBe(editedAt)
  } finally {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})
