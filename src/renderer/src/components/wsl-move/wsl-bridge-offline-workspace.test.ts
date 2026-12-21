import { describe, expect, it } from 'vitest'
import { selectWslBridgeOfflineWorkspaceDistro } from './wsl-bridge-offline'

const OFFLINE = { wslBridgeOffline: true }
const DRIVE_PROJECT = { path: 'C:\\src\\web' }
const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'
const UBUNTU_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\me'
const NO_SHARES = { owner: null, workspace: null }

describe("a Windows-drive project's workspace while the bridge is offline", () => {
  it.each([
    ['inside WSL', MIRRORED, NO_SHARES],
    [
      'on a drive letter mapped into WSL',
      'W:\\orca\\workspaces\\web-feature',
      { owner: null, workspace: UBUNTU_HOME }
    ]
  ])('names the distro of a workspace %s', (_case, path, shares) => {
    expect(selectWslBridgeOfflineWorkspaceDistro(OFFLINE, DRIVE_PROJECT, path, shares)).toBe(
      'Ubuntu'
    )
  })

  it.each([
    ['the bridge is online', { wslBridgeOffline: false }, DRIVE_PROJECT, MIRRORED, NO_SHARES],
    ['the workspace is on a drive', OFFLINE, DRIVE_PROJECT, 'C:\\src\\web-feature', NO_SHARES],
    [
      'the workspace is a drive seen through WSL',
      OFFLINE,
      DRIVE_PROJECT,
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\web-feature',
      NO_SHARES
    ],
    [
      'the project itself is in WSL (its header says so)',
      OFFLINE,
      { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\web' },
      MIRRORED,
      NO_SHARES
    ],
    [
      'the project is on a drive letter mapped into WSL (its header says so)',
      OFFLINE,
      { path: 'W:\\web' },
      MIRRORED,
      { owner: UBUNTU_HOME, workspace: null }
    ],
    [
      'the project is a folder, whose Task Folder in WSL stays online',
      OFFLINE,
      { path: 'C:\\notes', kind: 'folder' as const },
      MIRRORED,
      NO_SHARES
    ],
    [
      'the project is on another host',
      OFFLINE,
      { ...DRIVE_PROJECT, connectionId: 'ssh-1' },
      MIRRORED,
      NO_SHARES
    ]
  ])('says nothing when %s', (_case, state, owner, path, shares) => {
    expect(selectWslBridgeOfflineWorkspaceDistro(state, owner, path, shares)).toBeNull()
  })
})
