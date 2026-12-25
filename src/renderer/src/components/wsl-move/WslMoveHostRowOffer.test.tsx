// @vitest-environment happy-dom
// After a move, a bridge project whose folder is already another project on the host stays behind
// (host-path-conflict). The host row must not keep offering a move that would take nothing.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { WslMoveHostRowOffer } from './WslMoveHostRowOffer'
import { wslBridgeMovableProjectCount } from './wsl-bridge-move-prompt-eligibility'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function repo(id: string, path: string, executionHostId?: Repo['executionHostId']): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {})
  }
}

const hostId = toRuntimeExecutionHostId('wsl-ubuntu')

function showRow(repos: Repo[]): void {
  useAppStore.setState({
    repos,
    wslHostStatuses: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count reads only environmentId, distro and state.
      'wsl-ubuntu': { environmentId: 'wsl-ubuntu', distro: 'Ubuntu', state: 'ready' } as never
    }
  })
  render(<WslMoveHostRowOffer distro="Ubuntu" />)
}

describe('the Move offer on a WSL host row', () => {
  it('offers a move for a bridge project the move would take', () => {
    showRow([repo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj')])

    expect(screen.getByTestId('wsl-move-host-offer').textContent).toContain('1 project')
  })

  it("hides when the only bridge project's folder is already a project on the host", () => {
    showRow([
      repo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj'),
      repo('moved', '/home/me/proj', hostId)
    ])

    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })
})

describe('wslBridgeMovableProjectCount with mapped drives', () => {
  it("counts a project saved under a drive mapped into the distro's share", () => {
    const catalog = {
      repos: [repo('mapped', 'W:\\proj')],
      folders: [],
      settings: null
    }

    expect(wslBridgeMovableProjectCount(catalog, 'Ubuntu', new Set())).toBe(0)
    expect(
      wslBridgeMovableProjectCount(catalog, 'Ubuntu', new Set(), [
        { letter: 'W', share: '\\\\wsl.localhost\\Ubuntu\\home\\me' }
      ])
    ).toBe(1)
  })
})

describe('the Move offer with a registered host that has no status this run', () => {
  it("hides when the bridge project's folder is already a project on that host", () => {
    useAppStore.setState({
      repos: [
        repo('bridge', '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj'),
        repo('moved', '/home/me/proj', hostId)
      ],
      wslHostStatuses: {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count reads only id and orcadDeployment.
      runtimeEnvironments: [
        { id: 'wsl-ubuntu', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
      ] as never
    })
    render(<WslMoveHostRowOffer distro="Ubuntu" />)

    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })
})

describe('the Move offer for a project on a mapped drive', () => {
  it("counts a W: project once main says W: maps into the distro's share", async () => {
    vi.stubGlobal('api', {
      ...window.api,
      wslDriveProject: {
        mappedDrives: vi.fn(async (letters: string[]) =>
          letters.map((letter) => ({ letter, share: '\\\\wsl.localhost\\Ubuntu\\home\\me' }))
        )
      }
    })
    showRow([repo('mapped', 'W:\\proj')])

    await vi.waitFor(() =>
      expect(screen.getByTestId('wsl-move-host-offer').textContent).toContain('1 project')
    )
  })

  it('counts one with a Windows Worktree location only while the distro makes its worktrees', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0' })
    vi.stubGlobal('api', {
      ...window.api,
      wslDriveProject: {
        mappedDrives: vi.fn(async (letters: string[]) =>
          letters.map((letter) => ({
            letter,
            share: letter === 'W' ? '\\\\wsl.localhost\\Ubuntu\\home\\me' : null
          }))
        )
      }
    })
    const runWith = (git: 'wsl' | 'windows-host') =>
      useAppStore.setState({
        projects: [
          {
            id: 'p',
            displayName: 'p',
            badgeColor: '#000000',
            sourceRepoIds: ['mapped'],
            localWindowsRuntimePreference: {
              kind: 'wsl',
              distro: 'Ubuntu',
              ...(git === 'windows-host' ? { git } : {})
            },
            createdAt: 0,
            updatedAt: 0
          }
        ]
      })
    runWith('wsl')
    showRow([{ ...repo('mapped', 'W:\\proj'), worktreeBasePath: 'C:\\trees' }])
    await vi.waitFor(() =>
      expect(screen.getByTestId('wsl-move-host-offer').textContent).toContain('1 project')
    )

    act(() => runWith('windows-host'))
    expect(screen.queryByTestId('wsl-move-host-offer')).toBeNull()
  })

  it('counts a legacy-split repo on a mapped drive, which the planner moves too', () => {
    const catalog = {
      repos: [repo('r', 'V:\\proj')],
      folders: [],
      settings: { wslDriveLegacyGitRepoIds: ['r'] }
    }

    expect(
      wslBridgeMovableProjectCount(catalog, 'Ubuntu', new Set(), [
        { letter: 'V', share: '\\\\wsl.localhost\\Ubuntu\\home\\me' }
      ])
    ).toBe(1)
  })
})
