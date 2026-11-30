import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { installServeService, type ServeServiceDeps } from './serve-service'

describe.skipIf(process.platform !== 'linux')('serve systemd unit paths', () => {
  const homeDir = '/home/orca-test'
  const fallbackDir = '/home/orca-test/.config/systemd/user'
  const deps: ServeServiceDeps = {
    platform: 'linux',
    env: {
      ORCA_USER_DATA_PATH: '/tmp/orca-test-profile',
      XDG_CONFIG_HOME: '/tmp/orca-shell-config',
      XDG_RUNTIME_DIR: '/tmp/orca-runtime'
    },
    homeDir,
    uid: 1000,
    run: async () => ({ code: 1, out: 'No session bus' })
  }
  const preview = (overrides: Partial<ServeServiceDeps> = {}) =>
    installServeService({ command: '/usr/bin/true', dryRun: true }, { ...deps, ...overrides })

  it('prefers persistent manager paths and rejects runtime-only paths', async () => {
    const directories = [
      ['/srv/orca config/systemd/user', '/srv/orca config/systemd/user'],
      ['/home/orca-test/.config/systemd/user', fallbackDir],
      ['/run/user/1000/systemd/user', fallbackDir],
      ['/tmp/orca-runtime/systemd/user', fallbackDir],
      ['/srv/config/systemd/user', '/srv/config/systemd/user', '/opt/extra/systemd/user.control']
    ]
    for (const [directory, expected, ...earlierPaths] of directories) {
      const result = await preview({
        run: async () => ({
          code: 0,
          out: JSON.stringify({
            type: 'as',
            data: [...earlierPaths, `${directory}.control`, directory]
          })
        })
      })

      expect(dirname(String(result.unitPath))).toBe(expected)
    }
  })

  it('keeps the default directory when the manager is unavailable', async () => {
    const result = await preview()
    expect(dirname(String(result.unitPath))).toBe(fallbackDir)
  })

  it('keeps the default directory when busctl succeeds with non-JSON output', async () => {
    const result = await preview({ run: async () => ({ code: 0, out: 'busctl debug output' }) })
    expect(dirname(String(result.unitPath))).toBe(fallbackDir)
  })
})
