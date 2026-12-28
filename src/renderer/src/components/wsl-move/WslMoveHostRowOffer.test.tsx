// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import { WslMoveHostRowOffer } from './WslMoveHostRowOffer'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function repo(id: string, path: string): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0
  }
}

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

describe('the Move offer for a project on a mapped drive', () => {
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
})
