import { expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { aiVaultHandoffDestinations } from './ai-vault-handoff-destinations'

it('keeps a local WSL transcript on its own distro even when an SSH target accepts ID resumes', () => {
  const destinations = aiVaultHandoffDestinations(
    {
      repos: [],
      projectGroups: [],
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
