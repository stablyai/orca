import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type * as MainI18n from '../i18n/main-i18n'
import { translateMain } from '../i18n/main-i18n'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type {
  OrcaUninstallPlan,
  OrcaUninstallSimpleEntry
} from '../../shared/uninstall/orca-uninstall-types'
import { runBackgroundService, serviceEntry } from './orca-uninstall-background-processes'
import type { OrcaUninstallHost } from './orca-uninstall-cleanup'

vi.mock('../i18n/main-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof MainI18n>()
  return { ...actual, translateMain: vi.fn(actual.translateMain) }
})

describe.skipIf(process.platform !== 'linux')('app uninstall background service', () => {
  const backgroundService = {
    location: 'orca-serve.service',
    state: 'present',
    detail: null
  } as const
  function planFor(entry: OrcaUninstallSimpleEntry | null): OrcaUninstallPlan {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runBackgroundService reads only backgroundService.
    return { backgroundService: entry } as OrcaUninstallPlan
  }
  const plan = planFor(backgroundService)

  function setup() {
    const root = mkdtempSync(join('/var/tmp', 'orca-uninstall-bg-'))
    const home = join(root, 'home')
    const managerDir = join(root, 'manager', 'systemd', 'user')
    mkdirSync(managerDir, { recursive: true })
    const unit = join(managerDir, 'orca-serve.service')
    writeFileSync(unit, '[Unit]\n')
    const reply = JSON.stringify({ type: 'as', data: [`${managerDir}.control`, managerDir] })
    const host = (run: ServeServiceRun) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runBackgroundService reads only these fields.
      ({ platform: 'linux', homeDir: home, uid: 1000, runServiceManager: run }) as OrcaUninstallHost
    return { root, unit, reply, host }
  }

  it('removes the unit found in the manager directory and verifies that path', async () => {
    const { root, unit, reply, host } = setup()
    try {
      const run: ServeServiceRun = async (program) => ({
        code: 0,
        out: program === 'busctl' ? reply : ''
      })
      const result = await runBackgroundService(plan, host(run))
      expect(result?.state).toBe('removed')
      expect(existsSync(unit)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not report removed when the manager query fails after planning found a unit', async () => {
    const { root, unit, host } = setup()
    try {
      const run: ServeServiceRun = async () => ({ code: 1, out: 'No session bus' })
      const result = await runBackgroundService(plan, host(run))
      expect(result?.state).toBe('error')
      expect(vi.mocked(translateMain)).toHaveBeenCalledWith(
        'settings.uninstall.backgroundService.unitsNotFound',
        expect.any(String)
      )
      expect(result?.detail).toBe(
        'Planned service units could not be found again; not reporting them removed'
      )
      expect(existsSync(unit)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the discovered path when busctl fails after removal starts', async () => {
    const { root, unit, reply, host } = setup()
    try {
      let busctlCalls = 0
      const run: ServeServiceRun = async (program) => {
        if (program !== 'busctl') {
          return { code: 1, out: 'disable failed' }
        }
        busctlCalls += 1
        return busctlCalls === 1 ? { code: 0, out: reply } : { code: 1, out: 'bus gone' }
      }
      const result = await runBackgroundService(plan, host(run))
      // The file is deleted by removal itself; verification must not depend on a second discovery.
      expect(result?.state).toBe('removed')
      expect(existsSync(unit)).toBe(false)
      expect(busctlCalls).toBe(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses to remove a stale fallback unit when the manager directory changed after planning', async () => {
    const { root, unit, reply, host } = setup()
    try {
      const fallback = join(root, 'home', '.config', 'systemd', 'user')
      mkdirSync(fallback, { recursive: true })
      const stale = join(fallback, 'orca-serve.service')
      writeFileSync(stale, '[Unit]\n')
      let busctlCalls = 0
      const run: ServeServiceRun = async (program) => {
        if (program !== 'busctl') {
          return { code: 0, out: '' }
        }
        busctlCalls += 1
        return busctlCalls === 1 ? { code: 0, out: reply } : { code: 1, out: 'bus gone' }
      }
      const planned = await serviceEntry(host(run))
      expect(planned?.unitDirectory).toBe(dirname(unit))

      const result = await runBackgroundService(planFor(planned), host(run))
      expect(result?.state).toBe('error')
      expect(vi.mocked(translateMain)).toHaveBeenCalledWith(
        'settings.uninstall.backgroundService.directoryChanged',
        expect.stringContaining('{{expectedDirectory}} -> {{actualDirectory}}'),
        { expectedDirectory: dirname(unit), actualDirectory: dirname(stale) }
      )
      expect(result?.detail).toBe(
        `Service unit directory changed since planning (${dirname(unit)} -> ${dirname(stale)}); nothing was removed`
      )
      expect(existsSync(unit)).toBe(true)
      expect(existsSync(stale)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not remove a same-name unit through a retargeted manager directory', async () => {
    const { root, unit, reply, host } = setup()
    try {
      const manager = dirname(unit)
      const first = join(root, 'first')
      const second = join(root, 'second')
      renameSync(manager, first)
      mkdirSync(second)
      writeFileSync(join(second, 'orca-serve.service'), '[Unit]\n')
      symlinkSync(first, manager)
      const serviceHost = host(async (program) => ({
        code: 0,
        out: program === 'busctl' ? reply : ''
      }))
      const plan = planFor(await serviceEntry(serviceHost))
      rmSync(manager)
      symlinkSync(second, manager)
      const result = await runBackgroundService(plan, serviceHost)
      expect(result?.targetChange).toBe('service-units')
      for (const dir of [first, second]) {
        expect(existsSync(join(dir, 'orca-serve.service'))).toBe(true)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('cleans the fallback directory when planning and execution both use it', async () => {
    const { root, host } = setup()
    try {
      const fallback = join(root, 'home', '.config', 'systemd', 'user')
      mkdirSync(fallback, { recursive: true })
      const unit = join(fallback, 'orca-serve.service')
      writeFileSync(unit, '[Unit]\n')
      const run: ServeServiceRun = async (program) => ({
        code: program === 'busctl' ? 1 : 0,
        out: ''
      })
      const planned = await serviceEntry(host(run))
      expect(planned?.unitDirectory).toBe(fallback)

      const result = await runBackgroundService(planFor(planned), host(run))
      expect(result?.state).toBe('removed')
      expect(existsSync(unit)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
