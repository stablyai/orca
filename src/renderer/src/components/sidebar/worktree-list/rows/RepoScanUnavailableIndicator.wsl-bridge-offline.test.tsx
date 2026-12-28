// @vitest-environment happy-dom
// A leftover \\wsl.localhost project shows offline with Move (or the WSL 1 conversion
// command, or Restart) and Remove, but only once main's gate says the bridge is offline.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
// Loads the lazy menu up front: on a cold CI runner its first import can outlast findByRole's one second.
import './RepoWslBridgeOfflineIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

const moveWslBridgeDistro = vi.hoisted(() => vi.fn(async () => {}))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
const writeClipboardText = vi.hoisted(() => vi.fn(async (_text: string) => {}))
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

const mappedDrives = vi.hoisted(() =>
  vi.fn(async (letters: string[]) =>
    letters.map((letter) => ({ letter, share: '\\\\wsl.localhost\\Ubuntu\\home\\me' }))
  )
)

function renderRepo(state: {
  offline: boolean
  path?: string
  settingOn?: boolean
  acceptsNewWork?: boolean
  wsl1?: boolean
  headerRepo?: Repo
  headerHostId?: string
  repos?: Repo[]
}): { openModal: ReturnType<typeof vi.fn> } {
  const distroRegistrations = vi.fn(async () => [{ name: 'Ubuntu', version: state.wsl1 ? 1 : 2 }])
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} },
    wslMove: { distroRegistrations },
    wslDriveProject: { mappedDrives },
    ui: { writeClipboardText }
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
    ...(state.repos ? { repos: state.repos } : {}),
    openModal
  })
  if (state.wsl1 !== undefined) {
    useWslBridgeDistroRegistry.setState({
      registry: { registered: new Set(['ubuntu']), wsl1: new Set(state.wsl1 ? ['ubuntu'] : []) }
    })
  }
  render(
    <TooltipProvider>
      <RepoScanUnavailableIndicator
        repo={state.headerRepo ?? (state.path ? { ...repo, path: state.path } : repo)}
        headerHostId={state.headerHostId}
      />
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
  it('sends a project the move refuses to the reason, never to Move', async () => {
    renderRepo({
      offline: true,
      wsl1: false,
      headerRepo: { ...repo, importedExternalWorktreePaths: ['C:\\trees\\proj'] }
    })
    await openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
    expect(screen.queryByText(/Move this project to the Ubuntu host/)).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: /why it can’t move/ }))
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', { kind: 'repo', id: 'repo-1' })
  })

  it('never offers Move once its folder is a project of its own on the host', async () => {
    renderRepo({
      offline: true,
      wsl1: false,
      repos: [
        repo,
        { ...repo, id: 'on-host', path: '/home/me/proj', executionHostId: 'runtime:wsl%3Aubuntu' }
      ]
    })
    act(() =>
      useAppStore.setState({
        runtimeEnvironments: [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields that make it Ubuntu's host.
          {
            id: 'wsl:ubuntu',
            name: 'Ubuntu',
            orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
          } as never
        ]
      })
    )
    await openMenu()
    expect(await screen.findByRole('menuitem', { name: /why it can’t move/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
  })
})
