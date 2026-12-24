import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import {
  wslBridgeMovePrompts,
  wslBridgeMovePromptsInRegistry,
  type WslBridgeMovePromptInput
} from './wsl-bridge-move-prompt-eligibility'

type Project = WslBridgeMovePromptInput['repos'][number]
const repo = (id: string, path: string): Project => ({ id, path })
const onHost = (id: string, path: string, environmentId = 'wsl:ubuntu'): Project => ({
  id,
  path,
  executionHostId: toRuntimeExecutionHostId(environmentId)
})
const folder = (id: string, folderPath: string): WslBridgeMovePromptInput['folders'][number] => ({
  id,
  folderPath
})
const parked = (
  distro: string,
  state: WslMoveOrchestratorRecord['state']
): WslMoveOrchestratorRecord => ({ distro, state, attempts: 0, appVersion: '1', updatedAt: 0 })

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
    openedDistros: new Set(),
    now: NOW,
    ...overrides
  }
}

describe('wslBridgeMovePrompts', () => {
  it("shows one prompt for a running distro's bridge projects with the switch on", () => {
    expect(wslBridgeMovePrompts(input())).toEqual([{ distro: 'Ubuntu', projects: 3 }])
  })

  it('shows for a distro whose project the user just opened, with no host running', () => {
    expect(
      wslBridgeMovePrompts(input({ hostStatuses: [], openedDistros: new Set(['ubuntu']) }))
    ).toEqual([{ distro: 'Ubuntu', projects: 3 }])
  })

  it('counts a project whose worktrees are on a drive mapped into its distro', () => {
    const project = {
      ...repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
      worktreeBasePath: 'W:\\trees'
    }
    expect(
      wslBridgeMovePrompts(
        input({
          repos: [project],
          folders: [],
          mappedDrives: [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }]
        })
      )
    ).toEqual([{ distro: 'Ubuntu', projects: 1 }])
  })

  it('stays hidden for a distro that is neither running nor just opened', () => {
    expect(
      wslBridgeMovePrompts(
        input({
          hostStatuses: [{ environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'distro-stopped' }]
        })
      )
    ).toEqual([])
  })

  it('stays hidden for a WSL 1 distro, which the removal notice tells to convert', () => {
    const registry = { registered: new Set(['ubuntu']), wsl1: new Set(['ubuntu']) }
    expect(wslBridgeMovePromptsInRegistry(wslBridgeMovePrompts(input()), registry)).toEqual([])
  })

  it('stays hidden for a distro the registry no longer lists, once the registry was read', () => {
    const prompts = wslBridgeMovePrompts(input())
    const listing = (names: string[]) => ({ registered: new Set(names), wsl1: new Set<string>() })
    expect(wslBridgeMovePromptsInRegistry(prompts, listing(['debian']))).toEqual([])
    expect(wslBridgeMovePromptsInRegistry(prompts, listing(['ubuntu']))).toEqual([
      { distro: 'Ubuntu', projects: 3 }
    ])
    expect(wslBridgeMovePromptsInRegistry(prompts, null)).toBe(prompts)
  })

  it('stays hidden with the switch off', () => {
    expect(wslBridgeMovePrompts(input({ enabled: false }))).toEqual([])
  })

  it('stays hidden until main has said what the user chose', () => {
    expect(wslBridgeMovePrompts(input({ recordsLoaded: false }))).toEqual([])
  })

  it('stays hidden with only Windows-drive projects', () => {
    const repos = [
      repo('c', 'C:\\src\\c'),
      repo('mnt', '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\d')
    ]
    expect(wslBridgeMovePrompts(input({ repos, folders: [] }))).toEqual([])
  })

  it('does not count repos kept on the legacy Windows-drive Git split', () => {
    const repos = [repo('r1', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a')]
    expect(
      wslBridgeMovePrompts(
        input({ repos, folders: [], settings: { wslDriveLegacyGitRepoIds: ['r1'] } })
      )
    ).toEqual([])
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

  it('stays hidden with no bridge projects', () => {
    expect(wslBridgeMovePrompts(input({ repos: [], folders: [] }))).toEqual([])
  })

  it('stays hidden while Not now holds, and shows again once it lapses', () => {
    const records = {
      ubuntu: parked('Ubuntu', { kind: 'parked', reason: 'not-now', until: NOW + 1 })
    }
    expect(wslBridgeMovePrompts(input({ records }))).toEqual([])
    expect(wslBridgeMovePrompts(input({ records, now: NOW + 1 }))).toHaveLength(1)
  })

  // A Restore leaves the record pending with the user's answer kept on it.
  it("keeps the answer after a Restore: never after Don't ask again, Not now only once lapsed", () => {
    const restored = (answer: WslMoveOrchestratorRecord['answer']) => ({
      ubuntu: { ...parked('Ubuntu', { kind: 'pending' }), answer }
    })
    const declined = restored({ choice: 'not-asked' })
    expect(
      wslBridgeMovePrompts(input({ records: declined, now: Number.MAX_SAFE_INTEGER }))
    ).toEqual([])
    const notNow = restored({ choice: 'not-now', until: NOW + 1 })
    expect(wslBridgeMovePrompts(input({ records: notNow }))).toEqual([])
    expect(wslBridgeMovePrompts(input({ records: notNow, now: NOW + 1 }))).toHaveLength(1)
  })

  it("stays hidden after Don't ask again", () => {
    const records = {
      ubuntu: parked('Ubuntu', { kind: 'parked', reason: 'declined', cause: 'not-asked' })
    }
    expect(wslBridgeMovePrompts(input({ records, now: Number.MAX_SAFE_INTEGER }))).toEqual([])
  })

  it("keeps one distro's choice off another distro's prompt", () => {
    const repos = [
      repo('u', '\\\\wsl.localhost\\Ubuntu\\home\\u\\a'),
      repo('d', '\\\\wsl.localhost\\Debian\\home\\u\\b')
    ]
    const records = {
      ubuntu: parked('Ubuntu', { kind: 'parked', reason: 'declined', cause: 'not-asked' })
    }
    expect(
      wslBridgeMovePrompts(
        input({
          repos,
          folders: [],
          records,
          hostStatuses: [
            { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'ready' },
            { environmentId: 'wsl:debian', distro: 'Debian', state: 'ready' }
          ]
        })
      )
    ).toEqual([{ distro: 'Debian', projects: 1 }])
  })

  it('stays hidden while a move is deferred on running work; the host row explains that', () => {
    const records = {
      ubuntu: parked('Ubuntu', { kind: 'deferred', blockers: [], rechecks: 0 })
    }
    expect(wslBridgeMovePrompts(input({ records }))).toEqual([])
  })

  describe('projects the move would refuse', () => {
    const conflicted = repo('dup', '\\\\wsl.localhost\\Ubuntu\\home\\u\\dup')
    const hostRow = onHost('added-on-host', '/home/u/dup')

    it('shows no prompt when the only project left is already a different project on the host', () => {
      expect(wslBridgeMovePrompts(input({ repos: [conflicted, hostRow], folders: [] }))).toEqual([])
    })

    it('leaves such a project out of the count while others can still move', () => {
      const { repos } = input()
      expect(wslBridgeMovePrompts(input({ repos: [...repos, conflicted, hostRow] }))).toEqual([
        { distro: 'Ubuntu', projects: 3 }
      ])
    })

    it('counts a folder the distro lists twice once', () => {
      const twice = repo('dup-again', '\\\\wsl$\\ubuntu\\home\\u\\dup')
      expect(wslBridgeMovePrompts(input({ repos: [conflicted, twice], folders: [] }))).toEqual([
        { distro: 'Ubuntu', projects: 1 }
      ])
    })

    it("still counts it when that folder belongs to another distro's host or a nested SSH row", () => {
      const elsewhere = onHost('debian-row', '/home/u/dup', 'wsl:debian')
      const overSsh = { ...onHost('ssh-row', '/home/u/dup'), connectionId: 'ssh-1' }
      const hostStatuses = [
        { environmentId: 'wsl:ubuntu', distro: 'Ubuntu', state: 'ready' as const },
        { environmentId: 'wsl:debian', distro: 'Debian', state: 'ready' as const }
      ]
      expect(
        wslBridgeMovePrompts(
          input({ repos: [conflicted, elsewhere, overSsh], folders: [], hostStatuses })
        )
      ).toEqual([{ distro: 'Ubuntu', projects: 1 }])
    })

    it('shows no prompt for a project the host already holds under its own id', () => {
      // Held whatever its path: the planner lists it as held by id, never as a path conflict.
      const moved = onHost('dup', '/home/u/elsewhere')
      expect(wslBridgeMovePrompts(input({ repos: [conflicted, moved], folders: [] }))).toEqual([])
    })
  })
})
