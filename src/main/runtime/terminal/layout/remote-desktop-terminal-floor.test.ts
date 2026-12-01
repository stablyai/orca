import { describe, expect, it } from 'vitest'
import { resolvePtyFirstSize, UNMEASURED_PTY_SIZE } from '../../../ipc/pty/delivery/pty-first-size'
import { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'

function floor(hostShowsTerminals: boolean): RemoteDesktopTerminalFloor {
  return new RemoteDesktopTerminalFloor({
    isMobileDriven: () => false,
    getTerminalSize: () => null,
    resolveHostTarget: () => UNMEASURED_PTY_SIZE,
    hostShowsTerminals: () => hostShowsTerminals,
    applyLayout: async () => ({ ok: true })
  })
}

describe('RemoteDesktopTerminalFloor last claimed viewport', () => {
  it('starts an unviewed headless terminal at the grid a desktop viewer last claimed', async () => {
    const headless = floor(false)
    await headless.updateViewer('pty-a', 'sub-a', 'client-a', 80, 20, false)
    expect(resolvePtyFirstSize({ lastClaimed: headless.lastClaimedViewport() })).toEqual(
      UNMEASURED_PTY_SIZE
    )

    await headless.updateViewer('pty-a', 'sub-a', 'client-a', 149, 52, true)
    await headless.updateViewer('pty-b', 'sub-b', 'client-a', 70, 18, false)
    expect(resolvePtyFirstSize({ lastClaimed: headless.lastClaimedViewport() })).toEqual({
      cols: 149,
      rows: 52
    })

    await headless.unregisterViewers('pty-a', ['sub-a'])
    await headless.updateViewer('pty-c', 'sub-c', 'client-b', 180, 60, true)
    await headless.updateViewer('pty-a', 'sub-a2', 'client-a', 80, 20, false)
    expect(headless.lastClaimedViewport()).toEqual({ cols: 180, rows: 60 })

    const windowed = floor(true)
    await windowed.updateViewer('pty-a', 'sub-a', 'client-a', 149, 52, true)
    expect(windowed.lastClaimedViewport()).toBeUndefined()
  })
})
