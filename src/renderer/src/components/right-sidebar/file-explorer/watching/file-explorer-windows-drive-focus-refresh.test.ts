// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isWindowsDriveMountPath } from '@/lib/workspace/wsl-host-windows-drive-watch'
import { useWindowsDriveFocusRefresh } from './file-explorer-windows-drive-focus-refresh'

const wslHost = {
  id: 'wsl-env',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
}

function setEnvironments(environments: readonly object[]): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and orcadDeployment.kind.
    runtimeEnvironments: environments as AppState['runtimeEnvironments']
  })
}

function mount(worktreePath: string, runtimeEnvironmentId: string | null) {
  const refreshTree = vi.fn(async () => 'refreshed' as const)
  renderHook(() =>
    useWindowsDriveFocusRefresh({
      worktreePath,
      runtimeEnvironmentId,
      refreshTreeRef: { current: refreshTree }
    })
  )
  return refreshTree
}

describe('Windows-drive focus refresh', () => {
  const initial = useAppStore.getState()
  afterEach(() => {
    cleanup()
    useAppStore.setState({
      runtimeEnvironments: initial.runtimeEnvironments,
      wslHostStatuses: initial.wslHostStatuses
    })
  })

  it('recognises drive mounts only', () => {
    expect(isWindowsDriveMountPath('/mnt/c')).toBe(true)
    expect(isWindowsDriveMountPath('/mnt/d/src/app')).toBe(true)
    expect(isWindowsDriveMountPath('/mnt/wsl/app')).toBe(false)
    expect(isWindowsDriveMountPath('/home/me/mnt/c')).toBe(false)
  })

  it('refreshes the tree when the window regains focus on a WSL host drive root', async () => {
    setEnvironments([wslHost])
    const refreshTree = mount('/mnt/c/src/app', 'wsl-env')
    expect(refreshTree).not.toHaveBeenCalled()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(refreshTree).toHaveBeenCalledTimes(1)
  })

  it('leaves a distro folder and a non-WSL host to their watchers', async () => {
    setEnvironments([wslHost, { id: 'ssh-env', orcadDeployment: null }])
    const distroFolder = mount('/home/me/app', 'wsl-env')
    const otherHost = mount('/mnt/c/src/app', 'ssh-env')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(distroFolder).not.toHaveBeenCalled()
    expect(otherHost).not.toHaveBeenCalled()
  })

  it('keeps the last tree while the distro is stopped, without reading or waking it', async () => {
    setEnvironments([wslHost])
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refresh reads only state and distro.
      wslHostStatuses: {
        'wsl-env': { state: 'distro-stopped', distro: 'Ubuntu' }
      } as unknown as AppState['wslHostStatuses']
    })
    const refreshTree = mount('/mnt/c/src/app', 'wsl-env')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(refreshTree).not.toHaveBeenCalled()
  })
})
