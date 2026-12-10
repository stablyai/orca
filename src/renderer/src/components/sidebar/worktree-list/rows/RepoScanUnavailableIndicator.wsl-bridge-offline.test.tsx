// @vitest-environment happy-dom
// Slice 10: a leftover \\wsl.localhost project shows offline with Move (or the WSL 1 conversion
// command, or Turn on) and Remove, but only once main's gate says the bridge is offline.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

const moveWslBridgeDistro = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/wsl-move/wsl-bridge-move-distro', () => ({ moveWslBridgeDistro }))

const repo: Repo = {
  id: 'repo-1',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj',
  displayName: 'proj',
  badgeColor: '#000',
  addedAt: 1
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWslBridgeDistroRegistry.setState({ registry: null })
})

function renderRepo(state: {
  offline: boolean
  settingOn?: boolean
  acceptsNewWork?: boolean
  wsl1?: boolean
}): { openModal: ReturnType<typeof vi.fn> } {
  const distroRegistrations = vi.fn(async () => [{ name: 'Ubuntu', version: state.wsl1 ? 1 : 2 }])
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} },
    wslMove: { distroRegistrations },
    ui: { writeClipboardText: vi.fn(async () => {}) }
  })
  const openModal = vi.fn()
  useAppStore.setState({
    detectedWorktreesByRepo: {},
    settings: {
      ...getDefaultSettings('/home/test'),
      experimentalWslHosts: state.settingOn ?? true
    },
    wslHostsAcceptNewWork: state.acceptsNewWork ?? true,
    wslBridgeOffline: state.offline,
    openModal
  })
  if (state.wsl1 !== undefined) {
    useWslBridgeDistroRegistry.setState({
      registry: { registered: new Set(['ubuntu']), wsl1: new Set(state.wsl1 ? ['ubuntu'] : []) }
    })
  }
  render(
    <TooltipProvider>
      <RepoScanUnavailableIndicator repo={repo} />
    </TooltipProvider>
  )
  return { openModal }
}

async function openMenu(): Promise<void> {
  const trigger = await screen.findByRole('button', { name: /Offline: opened from Windows/ })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
}

describe('a leftover bridge project', () => {
  it('shows nothing new with the gate off', async () => {
    renderRepo({ offline: false })
    await act(async () => {})
    expect(document.querySelector('[data-repo-wsl-bridge-offline]')).toBeNull()
  })

  it('shows offline, and Move routes to the existing move for this project', async () => {
    renderRepo({ offline: true, wsl1: false })
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Ubuntu host…' }))
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', { kind: 'repo', id: 'repo-1' })
  })

  it('offers Remove, which opens the usual remove confirmation', async () => {
    const { openModal } = renderRepo({ offline: true, wsl1: false })
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from Orca…' }))
    expect(openModal).toHaveBeenCalledWith(
      'confirm-remove-folder',
      expect.objectContaining({ repoId: 'repo-1' })
    )
  })

  it('on WSL 1, gives the conversion command before any Move', async () => {
    renderRepo({ offline: true, wsl1: true })
    await openMenu()
    expect(
      await screen.findByRole('menuitem', { name: 'Copy wsl --set-version Ubuntu 2' })
    ).toBeTruthy()
    expect(screen.getByText(/Convert it with wsl --set-version Ubuntu 2/)).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Remove from Orca…' })).toBeTruthy()
  })

  it('with the WSL hosts switch off, stays offline and offers Turn on before Move', async () => {
    renderRepo({ offline: true, settingOn: false, wsl1: false })
    await openMenu()
    expect(await screen.findByRole('menuitem', { name: 'Turn on WSL hosts' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
  })
})
