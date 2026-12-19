import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { selectAiVaultResumeTargetState } from './ai-vault-session-resume'
import { aiVaultHandoffDestinations } from './ai-vault-handoff-destinations'

it('omits an SSH destination when a detected copy disputes its ownership', () => {
  const hostId = 'ssh:server'
  const repoId = TEST_REPO.id
  const workspace = makeWorktree({ id: `${repoId}::/repo1`, repoId, path: '/repo1', hostId })
  const state: AppState = {
    ...useAppStore.getInitialState(),
    repos: [{ ...TEST_REPO, executionHostId: hostId, connectionId: 'server' }],
    worktreesByRepo: { [repoId]: [workspace] }
  }
  const choices = (snapshot: AppState) =>
    aiVaultHandoffDestinations(
      selectAiVaultResumeTargetState(snapshot),
      {
        session: { executionHostId: hostId, filePath: '/home/dev/.codex/sessions/rollout.jsonl' },
        request: {
          worktreeId: 'folder:source',
          workspacePath: '/home/dev',
          source: { sourceAgent: 'codex', capturedText: 'Review the login flow.' },
          launchSource: 'sidebar'
        }
      },
      () => {}
    )?.choices.map((choice) => choice.worktreeId)
  expect(choices(state)).toEqual([workspace.id])
  expect(
    choices({
      ...state,
      detectedWorktreesByRepo: {
        [repoId]: {
          repoId,
          authoritative: true,
          source: 'git',
          worktrees: [
            {
              ...workspace,
              hostId: 'local',
              ownership: 'external',
              visible: true,
              selectedCheckout: false
            }
          ]
        }
      }
    })
  ).toBeUndefined()
})

it('keeps a local WSL transcript on its own distro even when an SSH target accepts ID resumes', () => {
  const destinations = aiVaultHandoffDestinations(
    {
      repos: [],
      projectGroups: [],
      detectedWorktreesByRepo: {},
      worktreesByRepo: {},
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'ubuntu',
          folderPath: String.raw`\\wsl.localhost\Ubuntu\home\dev\project`,
          executionHostId: 'local'
        }),
        makeFolderWorkspace({
          id: 'debian',
          folderPath: String.raw`\\wsl.localhost\Debian\home\dev\project`,
          executionHostId: 'local'
        }),
        makeFolderWorkspace({
          id: 'ssh',
          folderPath: '/home/dev/project',
          executionHostId: 'ssh:server'
        })
      ]
    },
    {
      session: {
        filePath: String.raw`\\wsl.localhost\Ubuntu\home\dev\.codex\sessions\rollout.jsonl`,
        executionHostId: 'local'
      },
      request: {
        worktreeId: 'folder:source',
        workspacePath: String.raw`\\wsl.localhost\Ubuntu\home\dev`,
        source: { sourceAgent: 'codex', capturedText: 'Review the login flow.' },
        launchSource: 'sidebar'
      }
    },
    () => {}
  )
  expect(destinations?.choices.map((choice) => choice.worktreeId)).toEqual(['folder:ubuntu'])
})
