import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPtyIpcSession, type PtyRendererDelivery } from '../session'
import { wirePtyIpcSession } from './wire-session'
import { resetWindowDeliveryForLifecycleReset } from './lifecycle-reset'
import { setDefaultPtyWindow } from './pty-window-move'
import {
  sendAdoptedPtySpawnedToRenderer,
  sendPtyExitToRenderer,
  sendPtySpawnedToRenderer
} from './exit'
import { ptyIncarnationById } from '../provider/ownership-state'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

let nextWebContentsId = 1

function createMockWindow() {
  const sent: { channel: string; payload: unknown }[] = []
  let destroyed = false
  const id = nextWebContentsId++
  const win: PtyRendererDelivery = {
    isDestroyed: () => destroyed,
    isFocused: () => true,
    isMinimized: () => false,
    isVisible: () => true,
    webContents: {
      id,
      isDestroyed: () => destroyed,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      },
      on: vi.fn(),
      removeListener: vi.fn()
    }
  }
  return {
    win,
    sent,
    spawnedCount: () => sent.filter((m) => m.channel === 'pty:spawned').length
  }
}

describe('switch-on pty:spawned renderer announcement deduplication', () => {
  afterEach(() => {
    ptyIncarnationById.clear()
  })

  it('skips redundant adoption pty:spawned after main commit while preserving restored, respawn, and reload announcements', () => {
    const first = createMockWindow()
    const session = createPtyIpcSession({ mainWindow: first.win })
    wirePtyIpcSession(session)

    // Main split spawns pty-1 (inc-1) and announces it once.
    ptyIncarnationById.set('pty-1', 'inc-1')
    sendPtySpawnedToRenderer(session, 'pty-1')
    expect(first.spawnedCount()).toBe(1)

    // Renderer attachPane adopts the same (pty-1, inc-1): must not emit a duplicate pty:spawned.
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-1', incarnationId: 'inc-1' })
    expect(first.spawnedCount()).toBe(1)

    // Pre-existing restored daemon PTY was never announced to this renderer: must emit once.
    ptyIncarnationById.set('pty-restored', 'inc-restored')
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-restored', incarnationId: 'inc-restored' })
    expect(first.spawnedCount()).toBe(2)

    // Same ptyId with a new incarnation must be announced again.
    ptyIncarnationById.set('pty-1', 'inc-2')
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-1', incarnationId: 'inc-2' })
    expect(first.spawnedCount()).toBe(3)

    // Exit clears the announcement so a later adoption/respawn with the same id is announced.
    sendPtyExitToRenderer(session, { id: 'pty-1', code: 0, incarnationId: 'inc-2' })
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-1', incarnationId: 'inc-2' })
    expect(first.spawnedCount()).toBe(4)

    // Renderer reload (lifecycle reset) clears prior announcements so adoption re-announces.
    resetWindowDeliveryForLifecycleReset(session, session.ptyWindowHolders.getDefaultSlot()!)
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-1', incarnationId: 'inc-2' })
    expect(first.spawnedCount()).toBe(5)

    // Swapping the default window gives the new window its own announcement.
    const second = createMockWindow()
    setDefaultPtyWindow(session, second.win)
    sendAdoptedPtySpawnedToRenderer(session, { id: 'pty-1', incarnationId: 'inc-2' })
    expect(second.spawnedCount()).toBe(1)
  })
})
