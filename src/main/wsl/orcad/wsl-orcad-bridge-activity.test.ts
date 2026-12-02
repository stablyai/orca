import { expect, it } from 'vitest'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { WslOrcadBridgeActivity, wslHostBridgeEvents } from './wsl-orcad-bridge-activity'
import { openWslConnectStopFence } from './wsl-orcad-connect-stop-fence'

it('keeps guest verification open after the server it stopped closes the bridge', () => {
  const distro = 'explicit-stop-test'
  const fence = openWslConnectStopFence(distro)
  try {
    const bridge = wslHostBridgeEvents(
      new WslOrcadBridgeActivity(),
      { distro, environmentId: 'wsl:explicit-stop-test' },
      () => true
    )
    bridge.opened()
    bridge.ended(true)
    expect(() => fence.assertNotStopped()).not.toThrow()

    noteWslDistroMayHaveStopped(distro)
    expect(() => fence.assertNotStopped()).toThrow('isn’t running')
  } finally {
    fence.dispose()
  }
})
