import { describe, expect, it } from 'vitest'
import { selectWslBridgeOfflineWorkspaceDistro } from './wsl-bridge-offline'

const OFFLINE = { wslBridgeOffline: true }
const DRIVE_PROJECT = { path: 'C:\\src\\web' }
const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'

describe("a Windows-drive project's workspace while the bridge is offline", () => {
  it('names the distro a workspace inside WSL sits in', () => {
    expect(selectWslBridgeOfflineWorkspaceDistro(OFFLINE, DRIVE_PROJECT, MIRRORED)).toBe('Ubuntu')
  })

  it.each([
    ['the bridge is online', { wslBridgeOffline: false }, DRIVE_PROJECT, MIRRORED],
    ['the workspace is on a drive', OFFLINE, DRIVE_PROJECT, 'C:\\src\\web-feature'],
    [
      'the workspace is a drive seen through WSL',
      OFFLINE,
      DRIVE_PROJECT,
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src\\web-feature'
    ],
    [
      'the project itself is in WSL (its header says so)',
      OFFLINE,
      { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\web' },
      MIRRORED
    ],
    [
      'the project is on another host',
      OFFLINE,
      { ...DRIVE_PROJECT, connectionId: 'ssh-1' },
      MIRRORED
    ]
  ])('says nothing when %s', (_case, state, owner, path) => {
    expect(selectWslBridgeOfflineWorkspaceDistro(state, owner, path)).toBeNull()
  })
})
