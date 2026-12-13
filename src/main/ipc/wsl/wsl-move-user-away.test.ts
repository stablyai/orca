// Stage 2's own move sleeps the user's terminals, so it runs only when they are away.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ powerMonitor: { getSystemIdleTime: () => 0 } }))
vi.mock('../ui', () => ({ getTrustedUIRendererWindow: () => null }))

const { WSL_MOVE_AUTO_IDLE_SECONDS, wslMoveUserAwayFrom } = await import('./wsl-move-user-away')

const window = (state: { minimized?: boolean; visible?: boolean; destroyed?: boolean } = {}) => ({
  isDestroyed: () => state.destroyed === true,
  isMinimized: () => state.minimized === true,
  isVisible: () => state.visible !== false
})

describe('whether the user is away', () => {
  it('is away once idle for the threshold, even with the window in front', () => {
    expect(wslMoveUserAwayFrom(() => WSL_MOVE_AUTO_IDLE_SECONDS - 1, window())).toBe(false)
    expect(wslMoveUserAwayFrom(() => WSL_MOVE_AUTO_IDLE_SECONDS, window())).toBe(true)
    expect(wslMoveUserAwayFrom(() => WSL_MOVE_AUTO_IDLE_SECONDS * 6, window())).toBe(true)
  })

  it('is away while the window is minimized, hidden, destroyed or missing', () => {
    expect(wslMoveUserAwayFrom(() => 0, window({ minimized: true }))).toBe(true)
    expect(wslMoveUserAwayFrom(() => 0, window({ visible: false }))).toBe(true)
    expect(wslMoveUserAwayFrom(() => 0, window({ destroyed: true }))).toBe(true)
    expect(wslMoveUserAwayFrom(() => 0, null)).toBe(true)
  })

  it('reads an idle time the OS cannot give as present', () => {
    const throws = () => {
      throw new Error('unsupported')
    }
    expect(wslMoveUserAwayFrom(throws, window())).toBe(false)
    expect(wslMoveUserAwayFrom(() => Number.NaN, window())).toBe(false)
    expect(wslMoveUserAwayFrom(() => 0, window())).toBe(false)
  })
})
