import { describe, expect, it } from 'vitest'
import { runInRemoteCliBrowserScope } from '../../desktop-browser-bridge/remote-cli-browser-scope'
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
})
