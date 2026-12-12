import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { getDefaultSettings, getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

it('keeps a hidden default-branch workspace muted while its listing is invalidated', async () => {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'orca-hidden-mute-')))
  onTestFinished(() => removeTempDirs([path]))
  await gitExecFileAsync(['init', '--quiet', '--initial-branch=main'], { cwd: path })
  const repo = {
    id: 'repo',
    path,
    displayName: 'repo',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'git' as const
  }
  const workspaceId = `repo::${path}`
  const meta: WorktreeMeta = {
    instanceId: 'main',
    hostId: 'local',
    displayName: '',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getAllWorktreeMeta: () => ({ [workspaceId]: meta }),
      getWorktreeMeta: (id) => (id === workspaceId ? meta : undefined),
      getUI: () => ({ ...getDefaultUIState(), hideDefaultBranchWorkspace: true }),
      getSettings: () => ({
        notifications: {
          ...getDefaultSettings(path).notifications,
          notifyHiddenWorkspaces: false
        }
      })
    })
  )
  expect(runtime.isWorkspaceNotificationMuted(workspaceId)).toBe(false)

  await runtime.listWorkspaceReferences(`path:${path}`)
  expect(runtime.isWorkspaceNotificationMuted(workspaceId)).toBe(true)

  runtime.invalidateResolvedWorktreeCache()
  expect(runtime.isWorkspaceNotificationMuted(workspaceId)).toBe(true)
})
