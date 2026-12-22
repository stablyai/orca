// @vitest-environment happy-dom
// #68299: a WSL host's search said "Full-text search is off on this computer", but Settings
// listed no row to turn it on, because the remote-server catalog leaves WSL hosts out.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AiVaultSearchStatus } from '../../../../../shared/ai-vault/search/ai-vault-search-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SessionHistorySettingsPane } from './SessionHistorySettingsPane'

// The catalog probes the servers it lists; WSL hosts are not among them, so it stays empty here.
vi.mock('../runtime-environments/catalog/use-runtime-environment-catalog', () => ({
  useRuntimeEnvironmentCatalog: () => ({ environments: [], detailsByEnvironmentId: {} })
}))
// The Advanced section's clear-index confirm is out of scope here.
vi.mock('./SessionSearchAdvancedSection', () => ({ SessionSearchAdvancedSection: () => null }))

const WSL_ID = 'wsl:ubuntu'
const WSL_HOST_ID = toRuntimeExecutionHostId(WSL_ID)
const SWITCH = { name: 'Search sessions on Ubuntu (WSL)' }

function searchStatus(enabled: boolean): AiVaultSearchStatus {
  return {
    enabled,
    phase: enabled ? 'current' : 'closed',
    filesIndexed: 0,
    filesDue: 0,
    filesFailed: 0,
    degradedRoots: [],
    lastReconcileAt: null,
    lastSweepCompletedAt: null,
    generation: 0
  }
}

const api = {
  searchStatus: vi.fn(async (_hostId?: string) => searchStatus(false)),
  setSearchEnabled: vi.fn(async (_hostId: string, enabled: boolean) => searchStatus(enabled))
}

const wslEnvironment: PublicKnownRuntimeEnvironment = {
  id: WSL_ID,
  name: 'Ubuntu (WSL)',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'rt-wsl-1',
  endpoints: [{ id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:1' }],
  preferredEndpointId: 'ws',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
}

/** null: main has not reported this host yet. */
function seedWslHost(state: WslHostConnectionState | null): void {
  useAppStore.setState({
    runtimeEnvironments: [wslEnvironment],
    wslHostStatuses:
      state === null
        ? {}
        : { [WSL_ID]: { environmentId: WSL_ID, distro: 'Ubuntu', state, detail: null } }
  })
}

/** Flush pending effects, so a status read the row would start has been issued. */
async function settle(): Promise<void> {
  await act(async () => {})
}

function renderPane() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pane resolves search settings from defaults.
  const settings = {} as GlobalSettings
  return render(
    <SessionHistorySettingsPane settings={settings} updateSettings={vi.fn(async () => {})} />
  )
}

beforeEach(() => {
  vi.stubGlobal('api', { ...window.api, aiVault: { ...window.api?.aiVault, ...api } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  api.searchStatus.mockClear()
  api.setSearchEnabled.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('SessionHistorySettingsPane WSL hosts', () => {
  it('lists a running WSL host and turns its search on through that host', async () => {
    seedWslHost('ready')
    renderPane()

    await waitFor(() => expect(api.searchStatus).toHaveBeenCalledWith(WSL_HOST_ID))
    const toggle = await screen.findByRole('switch', SWITCH)
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false))
    await act(async () => {
      fireEvent.click(toggle)
    })

    expect(api.setSearchEnabled).toHaveBeenCalledWith(WSL_HOST_ID, true)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  })

  const NOT_RUNNING = 'Not running. Start it to change session search.'
  // Failed, unverifiable or unreported is not proof the distro stopped, so the copy stays neutral.
  const UNAVAILABLE = 'Not available right now.'
  it.each<[WslHostConnectionState | null, string]>([
    ['distro-stopped', NOT_RUNNING],
    ['idle', NOT_RUNNING],
    ['closed', UNAVAILABLE],
    ['failed', UNAVAILABLE],
    ['unverifiable', UNAVAILABLE],
    [null, UNAVAILABLE]
  ])('lists a %s WSL host without asking it anything (%s)', async (state, copy) => {
    seedWslHost(state)
    renderPane()

    const toggle = await screen.findByRole('switch', SWITCH)
    expect(toggle.hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(copy)).toBeTruthy()
    // "Enable everywhere" offers only hosts that answered off; this one never does.
    expect(screen.queryByRole('button', { name: 'Enable everywhere' })).toBeNull()
    await settle()
    expect(api.searchStatus).not.toHaveBeenCalledWith(WSL_HOST_ID)
    expect(api.setSearchEnabled).not.toHaveBeenCalled()
  })

  it.each<WslHostConnectionState>(['connecting', 'reconnecting'])(
    'shows a %s WSL host as checking and waits for it to be ready before asking',
    async (state) => {
      seedWslHost(state)
      renderPane()

      const toggle = await screen.findByRole('switch', SWITCH)
      expect(toggle.hasAttribute('disabled')).toBe(true)
      expect(screen.getByText('Checking…')).toBeTruthy()
      // A host still starting has not answered off, so "Enable everywhere" must not target it.
      expect(screen.queryByRole('button', { name: 'Enable everywhere' })).toBeNull()
      await settle()
      expect(api.searchStatus).not.toHaveBeenCalledWith(WSL_HOST_ID)
    }
  )
})
