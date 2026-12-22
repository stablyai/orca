// @vitest-environment happy-dom
// Slice 10: a folder-backed project group under \\wsl.localhost shows offline on its header, with
// Move (preselecting the group's bridge folder workspaces) and Remove, once the bridge is offline.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { FolderGroupWslBridgeOfflineIndicator } from './FolderGroupWslBridgeOfflineIndicator'

const moveWslBridgeDistro = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/components/wsl-move/wsl-bridge-move-distro', () => ({ moveWslBridgeDistro }))

const ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\me\\notes'
const group: ProjectGroup = {
  id: 'group-1',
  name: 'notes',
  parentPath: ROOT,
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}
const folder = (id: string, folderPath: string, projectGroupId = 'group-1'): FolderWorkspace => ({
  id,
  projectGroupId,
  name: id,
  folderPath,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWslBridgeDistroRegistry.setState({ registry: null })
})

function renderHeader(
  offline: boolean,
  options: { settingOn?: boolean; wsl1?: boolean; acceptsNewWork?: boolean; root?: string } = {}
): { onDelete: ReturnType<typeof vi.fn> } {
  const root = options.root ?? ROOT
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: { wslHosts: {} },
    wslMove: {
      distroRegistrations: vi.fn(async () => [{ name: 'Ubuntu', version: options.wsl1 ? 1 : 2 }])
    }
  })
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      experimentalWslHosts: options.settingOn ?? true
    },
    wslHostsAcceptNewWork: options.acceptsNewWork ?? true,
    wslBridgeOffline: offline,
    folderWorkspaces: [
      folder('a', `${root}\\a`),
      folder('b', `${root}\\b`),
      folder('c', 'C:\\src\\c'),
      folder('other', `${root}\\x`, 'group-2')
    ]
  })
  useWslBridgeDistroRegistry.setState({
    registry: { registered: new Set(['ubuntu']), wsl1: new Set(options.wsl1 ? ['ubuntu'] : []) }
  })
  const onDelete = vi.fn()
  render(
    <FolderGroupWslBridgeOfflineIndicator
      group={{ ...group, parentPath: root }}
      label="notes"
      hostId="local"
      onDelete={onDelete}
    />
  )
  return { onDelete }
}

async function openMenu(): Promise<void> {
  const trigger = await screen.findByRole('button', { name: /Offline: opened from Windows/ })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
  })
}

describe("a leftover bridge folder group's header", () => {
  it('shows nothing with the gate off', async () => {
    renderHeader(false)
    await act(async () => {})
    expect(document.querySelector('[data-repo-wsl-bridge-offline]')).toBeNull()
  })

  it("shows offline, and Move preselects the group's bridge folder workspaces", async () => {
    renderHeader(true)
    await openMenu()
    expect(screen.getByText(/Move these folder workspaces to the Ubuntu host/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move to Ubuntu host…' }))
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', [
      { kind: 'folder', id: 'a' },
      { kind: 'folder', id: 'b' }
    ])
  })

  it('with WSL hosts off, offers Move, which turns them on', async () => {
    renderHeader(true, { settingOn: false })
    await openMenu()
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Turn on WSL hosts and move to Ubuntu host…' })
    )
    expect(moveWslBridgeDistro).toHaveBeenCalledWith('Ubuntu', [
      { kind: 'folder', id: 'a' },
      { kind: 'folder', id: 'b' }
    ])
  })

  it('on WSL 1, says to convert, matching the command the menu offers', async () => {
    renderHeader(true, { wsl1: true })
    await openMenu()
    expect(
      await screen.findByRole('menuitem', { name: 'Copy wsl --set-version Ubuntu 2' })
    ).toBeTruthy()
    expect(screen.getByText(/Convert it with wsl --set-version Ubuntu 2/)).toBeTruthy()
    // In the group's own words: its folder workspaces, not "this project".
    expect(screen.getByText(/then move these folder workspaces to its host/)).toBeTruthy()
    expect(screen.queryByText(/this project/)).toBeNull()
    expect(screen.queryByText(/Move these folder workspaces to the Ubuntu host/)).toBeNull()
  })

  it('with moves paused, says so and offers only Remove', async () => {
    renderHeader(true, { acceptsNewWork: false })
    await openMenu()
    await screen.findByRole('menuitem', { name: 'Remove from Orca…' })
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Remove from Orca…'
    ])
    expect(
      screen.getByText(
        /moves to WSL hosts are paused for now\. You can remove these folder workspaces/
      )
    ).toBeTruthy()
    expect(screen.queryByText(/Move these folder workspaces to the Ubuntu host/)).toBeNull()
  })

  it("offers Remove, which opens the group's own remove dialog", async () => {
    const { onDelete } = renderHeader(true)
    await openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from Orca…' }))
    expect(onDelete).toHaveBeenCalledWith('group-1', 'notes', 'local')
  })
})

describe('a folder group on a Windows drive seen through WSL', () => {
  const DRIVE_ROOT = '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\notes'

  it('shows offline and offers its drive path, which only opens the confirm dialog', async () => {
    renderHeader(true, { root: DRIVE_ROOT })
    const trigger = await screen.findByRole('button', { name: 'Offline: opened through Ubuntu' })
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    expect(screen.queryByRole('menuitem', { name: 'Move to Ubuntu host…' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open at C:\\notes…' }))
    expect(useAppStore.getState().activeModal).toBe('wsl-drive-unc-convert')
    expect(useAppStore.getState().modalData).toMatchObject({
      distro: 'Ubuntu',
      drivePath: 'C:\\notes',
      repoIds: [],
      folderWorkspaceIds: ['a', 'b']
    })
    expect(moveWslBridgeDistro).not.toHaveBeenCalled()
  })
})
