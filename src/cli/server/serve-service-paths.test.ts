import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  installServeService,
  readServeServiceStatus,
  uninstallServeService,
  type ServeServiceDeps
} from './serve-service'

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

  it('uses the manager directory for install, status and uninstall alike', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-unit-dir-'))
    try {
      const managerDir = join(root, 'manager config', 'systemd', 'user')
      mkdirSync(managerDir, { recursive: true })
      const calls: string[] = []
      const run: ServeServiceDeps['run'] = async (cmd, args) => {
        calls.push(`${cmd} ${args.join(' ')}`)
        return cmd === 'busctl'
          ? {
              code: 0,
              out: JSON.stringify({ type: 'as', data: [`${managerDir}.control`, managerDir] })
            }
          : { code: 0, out: '' }
      }
      const options = { homeDir: join(root, 'home'), run }
      const dry = await preview(options)
      const unitPath = String(dry.unitPath)
      expect(dirname(unitPath)).toBe(managerDir)

      writeFileSync(unitPath, '[Unit]\n')
      const status = await readServeServiceStatus({ ...deps, ...options })
      expect(status.unitPath).toBe(unitPath)
      expect(status.installed).toBe(true)

      const removed = await uninstallServeService({ ...deps, ...options })
      expect(removed).toMatchObject({ removed: true, unitPath })
      expect(existsSync(unitPath)).toBe(false)
      expect(calls.filter((c) => c.startsWith('busctl'))).toHaveLength(3)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
