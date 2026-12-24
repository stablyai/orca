// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'
// The indicator loads this lazily; a cold load can outlast findByRole's one second.
import './RepoWslDistroStoppedIndicator'

const start = vi.hoisted(() => vi.fn(async (_environmentId: string) => true))
vi.mock('@/runtime/hosts/wsl/wsl-host-user-start', () => ({
  startWslHostAndReloadProjects: start
}))

const STOPPED = /WSL distro Ubuntu is stopped/

const wslEnvironment: PublicKnownRuntimeEnvironment = {
  id: 'wsl-1',
  name: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'rt-wsl-1',
  endpoints: [{ id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:1' }],
  preferredEndpointId: 'ws',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
}

const repo: Repo = {
  id: 'repo-1',
  path: '/home/me/proj',
  displayName: 'proj',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: 'runtime:wsl-1'
}

/** A host main reported stopped after it was connected: no local scan ever marked the repo. */
function renderStoppedHostRepo(settingOn: boolean): { scan: ReturnType<typeof vi.fn> } {
  const scan = vi.fn(async () => {})
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} },
    worktrees: { ...window.api?.worktrees, scanStartingWslDistro: scan }
  })
  useAppStore.setState({
    detectedWorktreesByRepo: {},
    settings: { ...getDefaultSettings('/home/test'), experimentalWslHosts: settingOn },
    runtimeEnvironments: [wslEnvironment],
    wslHostStatuses: {
      'wsl-1': { environmentId: 'wsl-1', distro: 'Ubuntu', state: 'distro-stopped', detail: null }
    }
  })
  render(
    <TooltipProvider>
      <RepoScanUnavailableIndicator repo={repo} />
    </TooltipProvider>
  )
  return { scan }
}

afterEach(() => {
  cleanup()
  start.mockClear()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('a WSL host project whose distro stopped live', () => {
  it.each([true, false])('shows the stopped indicator (WSL hosts setting on: %s)', async (on) => {
    renderStoppedHostRepo(on)
    expect(await screen.findByRole('button', { name: STOPPED })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /WSL hosts are turned off/ })).toBeNull()
  })

  it('starts the host on click instead of scanning a local distro path', async () => {
    const { scan } = renderStoppedHostRepo(true)
    fireEvent.click(await screen.findByRole('button', { name: STOPPED }))
    await vi.waitFor(() => expect(start).toHaveBeenCalledWith('wsl-1'))
    expect(scan).not.toHaveBeenCalled()
  })

  it('offers a reconnect, not a scan, for a host project', async () => {
    renderStoppedHostRepo(true)
    expect(await screen.findByRole('button', { name: /Start distro and reconnect/ })).toBeTruthy()
  })

  it('lets a local UNC stop take precedence over the host stop', async () => {
    renderStoppedHostRepo(true)
    act(() => {
      useAppStore.setState({
        detectedWorktreesByRepo: {
          [repo.id]: {
            repoId: repo.id,
            authoritative: false,
            source: 'git',
            worktrees: [],
            wslDistroStopped: { distro: 'Debian', state: 'stopped' }
          }
        }
      })
    })
    expect(await screen.findByRole('button', { name: /WSL distro Debian is stopped/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: STOPPED })).toBeNull()
  })

  it.each(['ready', 'connecting'] as const)(
    'clears once the host status turns %s',
    async (state) => {
      renderStoppedHostRepo(true)
      await screen.findByRole('button', { name: STOPPED })
      act(() => {
        useAppStore.setState({
          wslHostStatuses: {
            'wsl-1': { environmentId: 'wsl-1', distro: 'Ubuntu', state, detail: null }
          }
        })
      })
      expect(screen.queryByRole('button', { name: STOPPED })).toBeNull()
    }
  )
})
