import { describe, expect, it } from 'vitest'
import {
  wslBridgeMovePrompts,
  type WslBridgeMovePromptInput
} from './wsl-bridge-move-prompt-eligibility'

type Project = WslBridgeMovePromptInput['repos'][number]
const repo = (id: string, path: string): Project => ({ id, path })
const folder = (id: string, folderPath: string): WslBridgeMovePromptInput['folders'][number] => ({
  id,
  folderPath
})

const NOW = 1_000_000

function input(overrides: Partial<WslBridgeMovePromptInput> = {}): WslBridgeMovePromptInput {
  return {
    enabled: true,
    recordsLoaded: true,
    records: {},
    repos: [
      repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
      repo('r2', '\\\\wsl$\\Ubuntu\\home\\u\\b'),
      repo('win', 'C:\\src\\c')
    ],
    folders: [folder('f1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\notes')],
    settings: { wslDriveLegacyGitRepoIds: [] },
    hostStatuses: [{ environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'ready' }],
    environments: [],
    openedDistros: new Set(),
    now: NOW,
    ...overrides
  }
}

describe('wslBridgeMovePrompts', () => {
  it('counts a project whose Worktree location is a Windows folder the move ignores', () => {
    const project = {
      ...repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
      worktreeBasePath: 'C:\\trees'
    }
    expect(wslBridgeMovePrompts(input({ repos: [project], folders: [] }))).toEqual([
      { distro: 'Ubuntu', projects: 1 }
    ])
  })

  it('leaves out a folder held by a registered host that has no status this run', () => {
    const repos = [
      repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
      { ...repo('r2', '/home/u/a'), executionHostId: 'runtime:env-1' as const }
    ]
    const environments = [
      {
        id: 'env-1',
        orcadDeployment: {
          kind: 'wsl' as const,
          distro: 'Ubuntu',
          localPort: 1,
          remotePort: 2
        }
      }
    ]
    const unconnected = input({
      repos,
      folders: [],
      environments,
      hostStatuses: [],
      openedDistros: new Set(['ubuntu'])
    })
    expect(wslBridgeMovePrompts(unconnected)).toEqual([])
  })

  it('stays hidden when the only project left has folders outside the distro', () => {
    const repos = [
      {
        ...repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
        importedExternalWorktreePaths: ['C:\\trees\\a']
      }
    ]
    expect(wslBridgeMovePrompts(input({ repos, folders: [] }))).toEqual([])
  })
})
