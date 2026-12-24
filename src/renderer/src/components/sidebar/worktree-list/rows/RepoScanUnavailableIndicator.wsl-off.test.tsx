// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type {
  WslHostConnectionState,
  WslHostStatus
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
// On cold runners, importing either lazy indicator can outlast findByRole's one-second wait.
import './RepoWslHostsTurnedOffIndicator'
import './RepoWslDistroStoppedIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

const TURNED_OFF = /WSL hosts are turned off/

const userStart = vi.hoisted(() => ({ start: vi.fn(async () => true) }))
vi.mock('@/runtime/hosts/wsl/wsl-host-user-start', () => ({
  startWslHostAndReloadProjects: userStart.start
}))

const wslEnvironment: PublicKnownRuntimeEnvironment = {
  id: 'wsl-1',
  name: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'rt-wsl-1',
  endpoints: [
    {
      id: 'ws',
      kind: 'websocket',
      label: 'WebSocket',
      endpoint: 'ws://127.0.0.1:1'
    }
  ],
  preferredEndpointId: 'ws',
  orcadDeployment: {
    kind: 'wsl',
    distro: 'Ubuntu',
    localPort: 1,
    remotePort: 1
  }
}

const repo: Repo = {
  id: 'repo-1',
  path: '/home/me/proj',
  displayName: 'proj',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: 'runtime:wsl-1'
}

function hostStatuses(state?: WslHostConnectionState): Record<string, WslHostStatus> {
  return state
    ? {
        'wsl-1': {
          environmentId: 'wsl-1',
          distro: 'Ubuntu',
          state,
          detail: null
        }
      }
    : {}
}

function settingsWith(settingOn: boolean | 'unset'): GlobalSettings {
  const { experimentalWslHosts: _unset, ...rest } = getDefaultSettings('/home/test')
  return settingOn === 'unset' ? rest : { ...rest, experimentalWslHosts: settingOn }
}

function renderIndicator(options: {
  /** Unset is the default-on rollout's state for everyone who never chose. */
  settingOn: boolean | 'unset'
  state?: WslHostConnectionState
  distroStopped?: boolean
}): void {
  useAppStore.setState({
    detectedWorktreesByRepo: options.distroStopped
      ? {
          [repo.id]: {
            repoId: repo.id,
            authoritative: false,
            source: 'git',
            worktrees: [],
            wslDistroStopped: { distro: 'Ubuntu', state: 'stopped' }
          }
        }
      : {},
    settings: settingsWith(options.settingOn),
    runtimeEnvironments: [wslEnvironment],
    wslHostStatuses: hostStatuses(options.state)
  })
  render(
    <TooltipProvider>
      <RepoScanUnavailableIndicator repo={repo} />
    </TooltipProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('RepoScanUnavailableIndicator with WSL hosts turned off', () => {
  it('explains the empty header and connects the host on a click, the user’s Connect', async () => {
    renderIndicator({ settingOn: false })
    fireEvent.click(await screen.findByRole('button', { name: /Connect$/ }))
    expect(userStart.start).toHaveBeenCalledExactlyOnceWith('wsl-1')
  })

  it('stays hidden when the setting was never set, since unset means on', async () => {
    renderIndicator({ settingOn: 'unset' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('button', { name: TURNED_OFF })).toBeNull()
  })

  it('stays hidden while the setting is on or the host is connected', async () => {
    renderIndicator({ settingOn: true })
    renderIndicator({ settingOn: false, state: 'ready' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('button', { name: TURNED_OFF })).toBeNull()
  })

  it('yields to the more specific stopped-distro and failed-host states', async () => {
    renderIndicator({ settingOn: false, distroStopped: true })
    expect(await screen.findByRole('button', { name: /is stopped/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: TURNED_OFF })).toBeNull()
    cleanup()
    renderIndicator({ settingOn: false, state: 'failed' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('button', { name: TURNED_OFF })).toBeNull()
  })
})
