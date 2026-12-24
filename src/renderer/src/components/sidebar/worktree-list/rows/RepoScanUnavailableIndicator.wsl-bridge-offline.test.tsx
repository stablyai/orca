// @vitest-environment happy-dom
// Slice 10: a leftover \\wsl.localhost project shows offline with Move (or the WSL 1 conversion
// command, or Restart) and Remove, but only once main's gate says the bridge is offline.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'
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
  it('shows nothing new with the gate off', async () => {
    renderRepo({ offline: false })
    await act(async () => {})
    expect(document.querySelector('[data-repo-wsl-bridge-offline]')).toBeNull()
  })

  it('shows offline, and Move routes to the existing move for this project', async () => {
    renderRepo({ offline: true, wsl1: false })
    await openMenu()
    // The text names the step the menu offers.
    expect(screen.getByText(/Move this project to the Ubuntu host/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Ubuntu host…' }))
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', { kind: 'repo', id: 'repo-1' })
  })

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

  it('shows a mapped-drive bridge project offline too, by the share main says its letter maps to', async () => {
    renderRepo({ offline: false, path: 'W:\\proj', wsl1: false })
    await act(async () => {})
    // Gate off: nothing asks main about the drive, and nothing shows.
    expect(mappedDrives).not.toHaveBeenCalled()
    expect(document.querySelector('[data-repo-wsl-bridge-offline]')).toBeNull()
    cleanup()
    renderRepo({ offline: true, path: 'W:\\proj', wsl1: false })
    await openMenu()
    expect(mappedDrives).toHaveBeenCalledWith(['W'])
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Ubuntu host…' }))
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', { kind: 'repo', id: 'repo-1' })
  })

  it("shows this computer's row offline when the header resolved its same-id SSH twin", async () => {
    const sshTwin: Repo = { ...repo, path: '/home/me/proj', connectionId: 'ssh-1' }
    const { openModal } = renderRepo({
      offline: true,
      wsl1: false,
      headerRepo: sshTwin,
      repos: [repo, sshTwin]
    })
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from Orca…' }))
    expect(openModal).toHaveBeenCalledWith(
      'confirm-remove-folder',
      expect.objectContaining({ repoId: 'repo-1', hostId: 'local' })
    )
  })

  it("leaves the SSH host's own header without the offline badge", async () => {
    const sshTwin: Repo = { ...repo, path: '/home/me/proj', connectionId: 'ssh-1' }
    renderRepo({
      offline: true,
      wsl1: false,
      headerRepo: sshTwin,
      headerHostId: 'ssh:ssh-1',
      repos: [repo, sshTwin]
    })
    await act(async () => {})
    expect(document.querySelector('[data-repo-wsl-bridge-offline]')).toBeNull()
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
    expect(screen.queryByText(/Move this project to the Ubuntu host/)).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Remove from Orca…' })).toBeTruthy()
  })

  it('on WSL 1, confirms the copy only after the write resolves', async () => {
    renderRepo({ offline: true, wsl1: true })
    await openMenu()
    await act(async () => {
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Copy wsl --set-version Ubuntu 2' })
      )
    })
    expect(writeClipboardText).toHaveBeenCalledWith('wsl --set-version Ubuntu 2')
    expect(toast.success).toHaveBeenCalledWith('Command copied')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('on WSL 1, reports a failed copy instead of leaving the rejection unhandled', async () => {
    writeClipboardText.mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
      )
    )
    renderRepo({ offline: true, wsl1: true })
    await openMenu()
    await act(async () => {
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Copy wsl --set-version Ubuntu 2' })
      )
    })
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('with moves paused, says so and offers only Remove', async () => {
    renderRepo({ offline: true, acceptsNewWork: false, wsl1: false })
    await openMenu()
    expect(await screen.findByRole('menuitem', { name: 'Remove from Orca…' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
    expect(screen.getByText(/moves to WSL hosts are paused for now/)).toBeTruthy()
    expect(screen.queryByText(/Move this project to the Ubuntu host/)).toBeNull()
  })
})
