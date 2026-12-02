import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import type * as FsPromises from 'node:fs/promises'
import type * as PromotionTarget from './config-settings-promotion-write-target'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'

const { home, fault } = vi.hoisted(() => {
  const fault: {
    beforeRename?: (from: string, to: string) => void
    beforeLink?: (from: string, to: string) => void
    beforeResolve?: (path: string) => Promise<void>
    afterResolve?: (path: string, target: string) => void
  } = {}
  return { home: { path: '' }, fault }
})

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => home.path }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      fault.beforeLink?.(String(args[0]), String(args[1]))
      return actual.link(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      fault.beforeRename?.(String(args[0]), String(args[1]))
      return actual.rename(...args)
    }
  }
})

vi.mock('./config-settings-promotion-write-target', async (importOriginal) => {
  const actual = await importOriginal<typeof PromotionTarget>()
  return {
    ...actual,
    resolvePromotionWriteTargetAsync: async (path: string) => {
      await fault.beforeResolve?.(path)
      const target = await actual.resolvePromotionWriteTargetAsync(path)
      fault.afterResolve?.(path, target.path)
      return target
    }
  }
})

import { runCodexConfigSyncWslPass } from './codex-config-sync-wsl-pass'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import { runExclusivelyForRuntimeAndSystemTrustConfig } from '../../trust/hooks/codex-hook-trust-queue'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { editCodexConfigToml } from '../../trust/toml/config-toml-hook-trust-async'

const MARKER = '# orca: tab edit kept from before the update'

describe.skipIf(process.platform === 'win32')('WSL Codex settings sync inside the distro', () => {
  let systemHome: string
  let runtimeHome: string

  beforeEach(() => {
    home.path = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-sync-')))
    systemHome = join(home.path, '.codex')
    runtimeHome = join(home.path, '.local/share/orca/codex-accounts/acct/home')
    mkdirSync(systemHome, { recursive: true })
    mkdirSync(runtimeHome, { recursive: true })
  })

  afterEach(() => {
    fault.beforeRename = undefined
    fault.beforeLink = undefined
    fault.beforeResolve = undefined
    fault.afterResolve = undefined
    rmSync(home.path, { recursive: true, force: true })
  })

  const writeBaseline = (extra: Record<string, unknown>): void => {
    writeFileSync(
      join(runtimeHome, '.orca-config-settings-baseline.json'),
      JSON.stringify({
        version: 3,
        settings: { model: '"gpt-a"', model_reasoning_effort: '"low"' },
        mcpServers: [],
        ...extra
      })
    )
  }
  const sync = () =>
    runCodexConfigSyncWslPass([
      'sync',
      '--system-home',
      systemHome,
      '--runtime-home',
      runtimeHome,
      '--protocol',
      '1'
    ])
  const systemToml = (): string => readFileSync(join(systemHome, 'config.toml'), 'utf-8')
  const runtimeToml = (): string => readFileSync(join(runtimeHome, 'config.toml'), 'utf-8')
  const baselineFile = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(runtimeHome, '.orca-config-settings-baseline.json'), 'utf-8'))

  it('promotes a tab edit left pending by the one-way build by rename, and a distro edit wins', async () => {
    writeFileSync(
      join(systemHome, 'config.toml'),
      'model = "gpt-a"\nmodel_reasoning_effort = "high"\n'
    )
    writeFileSync(
      join(runtimeHome, 'config.toml'),
      'model = "gpt-b"\nmodel_reasoning_effort = "medium"\n'
    )
    writeBaseline({})
    const inodeBefore = statSync(join(systemHome, 'config.toml')).ino

    const output = await sync()

    expect(output.homes[0]).toMatchObject({ runtimeHome, complete: true, error: null })
    expect(systemToml()).toBe('model = "gpt-b"\nmodel_reasoning_effort = "high"\n')
    // Replaced by rename, never truncated and rewritten in place.
    expect(statSync(join(systemHome, 'config.toml')).ino).not.toBe(inodeBefore)
    expect(runtimeToml()).toContain('model = "gpt-b"')
    expect(runtimeToml()).toContain('model_reasoning_effort = "high"')
  })

  it('recovers a pending tab edit from an interrupted runtime config write', async () => {
    writeFileSync(join(systemHome, 'config.toml'), 'model = "gpt-a"\n')
    writeFileSync(join(runtimeHome, 'config.toml.orca-guarded'), 'model = "gpt-b"\n')
    writeBaseline({})

    expect((await sync()).homes[0]).toMatchObject({ complete: true, error: null })
    expect(systemToml()).toBe('model = "gpt-b"\n')
    expect(runtimeToml()).toContain('model = "gpt-b"')
  })

  it('preserves a save arriving just as the mirror publishes', async () => {
    const runtimePath = join(runtimeHome, 'config.toml')
    writeFileSync(join(systemHome, 'config.toml'), 'model = "gpt-b"\n')
    writeFileSync(runtimePath, 'model = "gpt-a"\n')
    writeBaseline({})
    fault.beforeRename = (from, to) => {
      if (to === runtimePath || from === runtimePath) {
        fault.beforeRename = undefined
        writeFileSync(
          runtimePath,
          'model = "gpt-a"\n\n[projects."/project"]\ntrust_level = "untrusted"\n'
        )
      }
    }

    await sync()
    expect(runtimeToml()).toContain('[projects."/project"]\ntrust_level = "untrusted"')
    expect(systemToml()).toBe('model = "gpt-b"\n')
  })

  it('mirrors through a runtime config symlink while retaining the link', async () => {
    const runtimePath = join(runtimeHome, 'config.toml')
    const target = join(runtimeHome, 'dotfile.toml')
    writeFileSync(join(systemHome, 'config.toml'), 'model = "system-choice"\n')
    writeFileSync(target, 'model = "gpt-a"\n')
    symlinkSync(target, runtimePath)
    writeBaseline({})

    expect((await sync()).homes[0]).toMatchObject({ complete: true, error: null })
    expect(lstatSync(runtimePath).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toContain('model = "system-choice"')
  })

  it('retains edits saved between promotion and mirroring for the next pass', async () => {
    const systemPath = join(systemHome, 'config.toml')
    const runtimePath = join(runtimeHome, 'config.toml')
    writeFileSync(systemPath, 'model = "gpt-a"\n')
    writeFileSync(runtimePath, 'model = "gpt-b"\n')
    writeBaseline({})
    fault.beforeRename = (_from, to) => {
      if (to !== systemPath) {
        return
      }
      fault.beforeRename = undefined
      writeFileSync(runtimePath, 'model = "new-user-save"\n')
    }

    await expect(
      syncSystemConfigIntoManagedCodexHome({
        runtimeHomePath: runtimeHome,
        systemHomePath: systemHome
      })
    ).resolves.toBe(false)
    expect(parseToml(runtimeToml()).model).toBe('new-user-save')
    expect(baselineFile()).toMatchObject({ settings: { model: '"gpt-a"' } })
  })

  it('leaves the active settings at their original name when hard-link publication is denied', async () => {
    const runtimePath = join(runtimeHome, 'config.toml')
    writeFileSync(join(systemHome, 'config.toml'), 'model = "system-choice"\n')
    writeFileSync(runtimePath, 'model = "gpt-a"\n')
    writeBaseline({})
    fault.beforeLink = () => {
      throw Object.assign(new Error('fixture denied hard links'), { code: 'EACCES' })
    }

    expect((await sync()).homes[0]).toMatchObject({ complete: false })
    expect(runtimeToml()).toBe('model = "gpt-a"\n')
  })

  it('finishes a retargeted pair transaction and keeps the queued writer on its original target', async () => {
    const runtime = join(runtimeHome, 'config.toml')
    const system = join(systemHome, 'config.toml')
    const second = join(systemHome, 'second.toml')
    writeFileSync(runtime, '# first\n')
    writeFileSync(second, '# second\n')
    symlinkSync(runtime, system)

    const entering = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const queued = Promise.withResolvers<string>()
    fault.beforeResolve = async (path) => {
      if (path !== system) {
        return
      }
      fault.beforeResolve = undefined
      entering.resolve()
      await resume.promise
    }
    const pair = runExclusivelyForRuntimeAndSystemTrustConfig(
      runtimeHome,
      () => editCodexConfigToml(system, (raw) => `${raw}# pair\n`),
      system
    )
    await entering.promise
    fault.afterResolve = (path, target) => {
      if (path === system) {
        queued.resolve(target)
      }
    }
    const other = runExclusivelyForCodexTrustConfig(system, (target) =>
      editCodexConfigToml(target, (raw) => `${raw}# queued\n`)
    )
    try {
      expect(await queued.promise).toBe(runtime)
      rmSync(system)
      symlinkSync(second, system)
    } finally {
      resume.resolve()
    }
    await Promise.all([pair, other])

    expect(readFileSync(runtime, 'utf8')).toBe('# first\n# queued\n')
    expect(readFileSync(second, 'utf8')).toBe('# second\n# pair\n')
    expect(lstatSync(system).isSymbolicLink()).toBe(true)
  })

  it('turns kept values into pending edits: a newer tab edit and a distro edit both still win', async () => {
    writeFileSync(
      join(systemHome, 'config.toml'),
      'model = "gpt-a"\nmodel_reasoning_effort = "high"\n'
    )
    writeFileSync(
      join(runtimeHome, 'config.toml'),
      // The tab changed model again after the one-way build kept gpt-b.
      `model = "gpt-c"\nmodel_reasoning_effort = "low" ${MARKER}\n`
    )
    writeBaseline({
      settings: {
        model: `"gpt-b" ${MARKER}`,
        model_reasoning_effort: `"low" ${MARKER}`
      },
      guestCarryForward: {
        settings: {
          model: { raw: '"gpt-b"', system: '"gpt-a"' },
          // The distro changed this key since it was kept: the distro wins.
          model_reasoning_effort: { raw: '"low"', system: '"medium"' }
        },
        registrations: []
      }
    })

    expect((await sync()).homes[0]).toMatchObject({ complete: true, error: null })
    expect(systemToml()).toBe('model = "gpt-c"\nmodel_reasoning_effort = "high"\n')
    expect(runtimeToml()).not.toContain(MARKER)
    expect(runtimeToml()).toContain('model = "gpt-c"')
    expect(runtimeToml()).toContain('model_reasoning_effort = "high"')
    expect(baselineFile()).not.toHaveProperty('guestCarryForward')
  })

  it('never appends a plugin table beside a plugin the distro defines inline', async () => {
    const distro = 'model = "gpt-a"\nplugins = { "docs@market" = { enabled = true } }\n'
    writeFileSync(join(systemHome, 'config.toml'), distro)
    writeFileSync(
      join(runtimeHome, 'config.toml'),
      'model = "gpt-a"\n\n[plugins."docs@market"]\nenabled = false\n'
    )
    writeBaseline({})

    await sync()

    // A second definition would leave the user's config unparseable.
    expect(systemToml()).toBe(distro)
  })

  it('still promotes a new plugin table beside dotted plugin keys in the distro', async () => {
    writeFileSync(
      join(systemHome, 'config.toml'),
      'model = "gpt-a"\nplugins."docs@market".enabled = true\n'
    )
    writeFileSync(
      join(runtimeHome, 'config.toml'),
      'model = "gpt-a"\nplugins."docs@market".enabled = true\n\n[plugins."new@market"]\nenabled = true\n'
    )
    writeBaseline({})

    await sync()

    expect(systemToml()).toContain('[plugins."new@market"]')
    expect(() => parseToml(systemToml())).not.toThrow()
  })

  it('syncs a home whose account store was moved off $HOME through a link', async () => {
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-store-')))
    try {
      rmSync(join(home.path, '.local/share/orca/codex-accounts'), { recursive: true })
      symlinkSync(elsewhere, join(home.path, '.local/share/orca/codex-accounts'))
      const movedHome = join(elsewhere, 'acct/home')
      mkdirSync(movedHome, { recursive: true })
      writeFileSync(join(systemHome, 'config.toml'), 'model = "gpt-a"\n')

      const output = await runCodexConfigSyncWslPass([
        'sync',
        '--system-home',
        systemHome,
        '--runtime-home',
        movedHome,
        '--protocol',
        '1'
      ])

      expect(output.homes[0]).toMatchObject({ complete: true, error: null })
      expect(readFileSync(join(movedHome, 'config.toml'), 'utf-8')).toContain('model = "gpt-a"')
    } finally {
      rmSync(elsewhere, { recursive: true, force: true })
    }
  })

  it('refuses paths outside the guest home and drive mounts', async () => {
    await expect(
      runCodexConfigSyncWslPass([
        'sync',
        '--system-home',
        '/etc/codex',
        '--runtime-home',
        runtimeHome,
        '--protocol',
        '1'
      ])
    ).rejects.toThrow(/refuses a path/)
  })
})
