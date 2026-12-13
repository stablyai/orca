// Stage 2's own move sleeps the user's terminals, so it runs only when they are away.
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ powerMonitor: { getSystemIdleTime: () => 0, on: () => {} } }))
vi.mock('../../window/app-window-registry', () => ({ fullAppWindows: () => [] }))

const { WSL_MOVE_AUTO_IDLE_SECONDS, WSL_MOVE_RESUME_GRACE_MS, wslMovePresenceFrom } =
  await import('./wsl-move-user-away')

const window = (state: { minimized?: boolean; visible?: boolean; destroyed?: boolean } = {}) => ({
  isDestroyed: () => state.destroyed === true,
  isMinimized: () => state.minimized === true,
  isVisible: () => state.visible !== false
})

describe('whether the user is away', () => {
  it('is away once idle for the threshold, even with the window in front', () => {
    expect(wslMovePresenceFrom(() => WSL_MOVE_AUTO_IDLE_SECONDS - 1, window(), null)).toBe('active')
    expect(wslMovePresenceFrom(() => WSL_MOVE_AUTO_IDLE_SECONDS, window(), null)).toBe('away')
  })

  it('is away while the window is minimized, hidden, destroyed or missing', () => {
    expect(wslMovePresenceFrom(() => 0, window({ minimized: true }), null)).toBe('away')
    expect(wslMovePresenceFrom(() => 0, window({ visible: false }), null)).toBe('away')
    expect(wslMovePresenceFrom(() => 0, window({ destroyed: true }), null)).toBe('away')
    expect(wslMovePresenceFrom(() => 0, null, null)).toBe('away')
  })

  it('reads an idle time the OS cannot give as present', () => {
    const throws = () => {
      throw new Error('unsupported')
    }
    expect(wslMovePresenceFrom(throws, window(), null)).toBe('idle-unreadable')
    expect(wslMovePresenceFrom(() => Number.NaN, window(), null)).toBe('idle-unreadable')
    expect(wslMovePresenceFrom(() => 0, window(), null)).toBe('active')
  })

  it('distrusts an idle time that may still count the sleep the computer just woke from', () => {
    const slept = () => 8 * 60 * 60
    expect(wslMovePresenceFrom(slept, window(), 1_000)).toBe('resumed')
    expect(wslMovePresenceFrom(slept, window(), WSL_MOVE_RESUME_GRACE_MS)).toBe('away')
  })
})
