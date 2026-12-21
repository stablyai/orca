import { describe, expect, it } from 'vitest'
import { discoverDesktopSessionEnv, type DesktopSessionProbe } from './linux-desktop-session-env'

function probe(overrides: Partial<DesktopSessionProbe> & { dirs?: Record<string, string[]> }) {
  const dirs = overrides.dirs ?? {}
  return {
    uid: 1000,
    env: {},
    readSystemdUserEnvironment: () => null,
    listDirectory: (path: string) => dirs[path] ?? [],
    ownerUid: (path: string) => (path === '/tmp/.X11-unix/X0' ? 0 : 1000),
    pathExists: (path: string) => path === '/run/user/1000/bus',
    ...overrides
  }
}

describe('discoverDesktopSessionEnv', () => {
  it('takes the display from the user manager and skips values systemd quoted', () => {
    const session = discoverDesktopSessionEnv(
      probe({
        readSystemdUserEnvironment: () =>
          [
            'HOME=/home/me',
            'WAYLAND_DISPLAY=wayland-0',
            'DISPLAY=:0',
            "XAUTHORITY=$'/run/user/1000/.mutter-Xwaylandauth.\\nX'",
            'XDG_RUNTIME_DIR=/run/user/1000'
          ].join('\n')
      })
    )
    expect(session).toEqual({
      WAYLAND_DISPLAY: 'wayland-0',
      DISPLAY: ':0',
      XDG_RUNTIME_DIR: '/run/user/1000',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus'
    })
  })

  it("falls back to this user's sockets, skipping other users' and Orca's Xvfb displays", () => {
    const session = discoverDesktopSessionEnv(
      probe({
        dirs: {
          '/run/user/1000': ['bus', 'wayland-1.lock', 'wayland-1'],
          '/tmp/.X11-unix': ['X99', 'X0', 'X1', 'X100']
        }
      })
    )
    expect(session).toMatchObject({ WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':1' })
  })

  it('finds no session when only Orca-managed virtual displays exist', () => {
    expect(
      discoverDesktopSessionEnv(probe({ dirs: { '/tmp/.X11-unix': ['X99', 'X101'] } }))
    ).toBeNull()
  })
})
