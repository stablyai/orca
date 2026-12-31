import { describe, expect, it } from 'vitest'
import { runInRemoteCliBrowserScope } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import {
  MOVED_REPO,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  resolveTabCreateWorkspace,
  resolveWorkspaceForThisDevice
} from './browser-tab-on-this-device'
import { RuntimeBrowserTabCreation } from './browser-tab-creation'

// A page on this device reaches this computer's localhost, so only its own user's command may ask.
describe('a browser tab on this device', () => {
  const creation = new RuntimeBrowserTabCreation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused or stopped create reads only these two members.
    {
      getAvailableAuthoritativeWindowId: () => 1,
      resolveBrowserWorkspace: () => Promise.reject(new Error('reached the workspace'))
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no case gets as far as the page targets.
    {} as never
  )
  const create = (caller?: Parameters<typeof creation.browserTabCreate>[1]) =>
    creation.browserTabCreate({ worktree: 'id:w', placement: { kind: 'thisDevice' } }, caller)
  const refused = '--on-this-device works only from the computer whose Orca desktop shows the tab.'

  it('is refused to a paired device', async () => {
    await expect(create({ pairedDeviceId: 'phone' })).rejects.toThrow(refused)
  })

  it("is refused to a command sent from a workspace's host", async () => {
    await expect(runInRemoteCliBrowserScope('w', () => create())).rejects.toThrow(refused)
  })

  it('is taken from this computer', async () => {
    await expect(create()).rejects.toThrow('reached the workspace')
  })

  it('is refused when the window closes while the workspace is looked up', async () => {
    let windowId: number | null = 1
    const host = {
      getAvailableAuthoritativeWindowId: () => windowId,
      resolveBrowserWorkspace: async () => {
        windowId = null
        return { id: 'w' }
      }
    }
    await expect(
      resolveTabCreateWorkspace(
        host,
        { placement: { kind: 'thisDevice' }, worktree: 'id:w' },
        false
      )
    ).rejects.toThrow('needs an Orca desktop window')
  })

  it("leaves a WSL folder's workspace reachable when the terminal's own distro is stopped", async () => {
    const host = {
      getAvailableAuthoritativeWindowId: () => 1,
      resolveBrowserWorkspace: () => Promise.reject(new Error('distro is stopped'))
    }
    const wslFolder = '\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
    const named = (placement: { kind: 'thisDevice'; wslFolder?: string }) =>
      resolveTabCreateWorkspace(host, { placement, worktree: 'path:/x' }, false)
    expect(await named({ kind: 'thisDevice', wslFolder })).toEqual({
      onThisDevice: true,
      thisDeviceWslFolder: wslFolder
    })
    await expect(named({ kind: 'thisDevice' })).rejects.toThrow('distro is stopped')
  })

  it('never opens in the workspace a recorded move left on this computer', async () => {
    const seeded = await seedRecordedWslMove(MOVED_REPO)
    const old = `${MOVED_REPO.id}::${MOVED_REPO.path}`
    const found = (instanceId?: string) => ({
      resolveBrowserWorkspace: async () => ({ id: old, hostId: 'local' as const, instanceId })
    })
    try {
      expect(await resolveWorkspaceForThisDevice(found('i1'), `id:${old}`)).toEqual({
        selector: 'identity:wt2:local:i1'
      })
      await expect(resolveWorkspaceForThisDevice(found(), `id:${old}`)).rejects.toThrow(
        'selector_not_found'
      )
    } finally {
      await seeded.cleanup()
    }
  })
})
