import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { HermesHookService } from './hook-service'
import { HERMES_PLUGIN_NAME } from './hermes-managed-plugin-source'

function createMemorySftp(
  files: Map<string, string>,
  hooks?: { onWriteFile?: (path: string) => void; failReaddir?: (path: string) => Error | null }
): SFTPWrapper {
  const enoent = (path: string): Error & { code: number } =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: 2 })

  const sftp = {
    readFile(path: string, _encoding: unknown, cb: (err: Error | null, data?: string) => void) {
      const value = files.get(path)
      if (value === undefined) {
        cb(enoent(path))
        return
      }
      cb(null, value)
    },
    writeFile(path: string, content: string, _options: unknown, cb: (err: Error | null) => void) {
      files.set(path, content)
      hooks?.onWriteFile?.(path)
      cb(null)
    },
    stat(path: string, cb: (err: Error | null, stats?: { mode: number }) => void) {
      if (files.has(path)) {
        cb(null, { mode: 0o100600 })
        return
      }
      const prefix = path.endsWith('/') ? path : `${path}/`
      if (path === '/' || [...files.keys()].some((key) => key.startsWith(prefix))) {
        cb(null, { mode: 0o040755 })
        return
      }
      cb(enoent(path))
    },
    lstat(
      path: string,
      cb: (err: Error | null, stats?: { isSymbolicLink: () => boolean }) => void
    ) {
      const prefix = path.endsWith('/') ? path : `${path}/`
      if (files.has(path) || [...files.keys()].some((key) => key.startsWith(prefix))) {
        cb(null, { isSymbolicLink: () => false })
        return
      }
      cb(enoent(path))
    },
    ext_openssh_rename(src: string, dst: string, cb: (err: Error | null) => void) {
      const value = files.get(src)
      if (value === undefined) {
        cb(enoent(src))
        return
      }
      files.delete(src)
      files.set(dst, value)
      cb(null)
    },
    rename(src: string, dst: string, cb: (err: Error | null) => void) {
      sftp.ext_openssh_rename(src, dst, cb)
    },
    unlink(path: string, cb: (err: Error | null) => void) {
      if (!files.delete(path)) {
        cb(enoent(path))
        return
      }
      cb(null)
    },
    chmod(_path: string, _mode: number, cb: (err: Error | null) => void) {
      cb(null)
    },
    readdir(path: string, cb: (err: Error | null, entries?: { filename: string }[]) => void) {
      const failure = hooks?.failReaddir?.(path)
      if (failure) {
        cb(failure)
        return
      }
      const prefix = path.endsWith('/') ? path : `${path}/`
      const names = new Set<string>()
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) {
          continue
        }
        const rest = key.slice(prefix.length)
        const first = rest.split('/')[0]
        if (first) {
          names.add(first)
        }
      }
      if (names.size === 0) {
        cb(enoent(path))
        return
      }
      cb(
        null,
        [...names].map((filename) => ({ filename }))
      )
    },
    mkdir(_path: string, cb: (err: Error | null) => void) {
      cb(null)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: in-memory test double implements every SFTPWrapper method used by remote hook installation
  return sftp as unknown as SFTPWrapper
}

describe('HermesHookService', () => {
  const originalHermesHome = process.env.HERMES_HOME
  const tempDirs: string[] = []

  const makeTempHome = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-hermes-hook-'))
    tempDirs.push(dir)
    process.env.HERMES_HOME = dir
    return dir
  }

  afterEach(() => {
    if (originalHermesHome === undefined) {
      delete process.env.HERMES_HOME
    } else {
      process.env.HERMES_HOME = originalHermesHome
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['__init__.py', 'plugin.yaml'])(
    'preserves an existing unmanaged local %s instead of overwriting it',
    async (fileName) => {
      const home = makeTempHome()
      const configPath = join(home, 'config.yaml')
      const pluginDir = join(home, 'plugins', HERMES_PLUGIN_NAME)
      const originalConfig = 'plugins:\nmodel: "001"\n'
      const userContent = '# user-owned plugin file\n'
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(configPath, originalConfig, 'utf-8')
      writeFileSync(join(pluginDir, fileName), userContent, 'utf-8')

      const service = new HermesHookService()
      const status = await service.install()

      expect(status.state).toBe('partial')
      expect(status.managedHooksPresent).toBe(false)
      expect(status.detail).toContain('not Orca-managed')
      expect(readFileSync(join(pluginDir, fileName), 'utf-8')).toBe(userContent)
      const sibling = fileName === '__init__.py' ? 'plugin.yaml' : '__init__.py'
      expect(existsSync(join(pluginDir, sibling))).toBe(false)
      expect(readFileSync(configPath, 'utf-8')).toBe(originalConfig)
    }
  )

  it('preserves an existing unmanaged remote plugin file instead of overwriting it', async () => {
    const remoteHome = '/home/user'
    const configPath = `${remoteHome}/.hermes/config.yaml`
    const initPath = `${remoteHome}/.hermes/plugins/${HERMES_PLUGIN_NAME}/__init__.py`
    const originalConfig = 'plugins:\nmodel: "001"\n'
    const userInit = '# custom user plugin\n'
    const files = new Map<string, string>([
      [configPath, originalConfig],
      [initPath, userInit]
    ])

    const service = new HermesHookService()
    const status = await service.installRemote(createMemorySftp(files), remoteHome)

    expect(status.state).toBe('partial')
    expect(status.managedHooksPresent).toBe(false)
    expect(status.detail).toContain('not Orca-managed')
    expect(files.get(initPath)).toBe(userInit)
    expect(files.get(configPath)).toBe(originalConfig)
  })

  it('redoes remote config edits when config.yaml changes after the initial read', async () => {
    const remoteHome = '/home/user'
    const configPath = `${remoteHome}/.hermes/config.yaml`
    const files = new Map<string, string>([[configPath, 'plugins:\nmodel: "old"\n']])
    let injectedSave = false
    const sftp = createMemorySftp(files, {
      onWriteFile(path) {
        if (!injectedSave && path.includes('/plugins/')) {
          injectedSave = true
          files.set(configPath, 'plugins:\nmodel: "new"\n')
        }
      }
    })

    const service = new HermesHookService()
    const status = await service.installRemote(sftp, remoteHome)

    expect(status.state).toBe('installed')
    expect(injectedSave).toBe(true)
    expect(parse(files.get(configPath) ?? '')).toMatchObject({
      model: 'new',
      plugins: { enabled: expect.arrayContaining([HERMES_PLUGIN_NAME]) }
    })
  })

  it('installs and removes hooks across live local profiles with safety guards', async () => {
    const home = makeTempHome()
    const profilesDir = join(home, 'profiles')
    const write = (rel: string, content: string): string => {
      const file = join(home, rel)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content, 'utf-8')
      return file
    }
    const pluginPath = (profile: string, ...parts: string[]): string =>
      join(profilesDir, profile, 'plugins', HERMES_PLUGIN_NAME, ...parts)
    const mutedConfig = 'plugins:\n  disabled:\n    - orca-status\n'
    const goneConfig = 'model: "gone"\n'
    const customConfig = 'model: "custom"\n'
    const customInit = '# user plugin\n'
    write('config.yaml', 'model: "root"\n')
    write('active_profile', 'active.v1\n')
    const installed = [
      ['work', write('profiles/work/config.yaml', 'model: "work"\n'), 'work'],
      ['active.v1', write('profiles/active.v1/config.yaml', 'model: "active"\n'), 'active']
    ] as const
    const mutedConfigPath = write('profiles/muted/config.yaml', mutedConfig)
    const goneConfigPath = write('profiles/gone/config.yaml', goneConfig)
    write('profiles/.deleted/gone', '')
    mkdirSync(join(profilesDir, 'empty'), { recursive: true })
    const customConfigPath = write('profiles/custom/config.yaml', customConfig)
    mkdirSync(pluginPath('custom'), { recursive: true })
    const customInitPath = pluginPath('custom', '__init__.py')
    writeFileSync(customInitPath, customInit, 'utf-8')

    const service = new HermesHookService()
    expect((await service.install()).state).toBe('installed')
    for (const [profile, configPath, model] of installed) {
      expect(existsSync(pluginPath(profile, 'plugin.yaml'))).toBe(true)
      expect(existsSync(pluginPath(profile, '__init__.py'))).toBe(true)
      expect(parse(readFileSync(configPath, 'utf-8'))).toMatchObject({
        model,
        plugins: { enabled: ['orca-status'] }
      })
    }
    expect(readFileSync(mutedConfigPath, 'utf-8')).toBe(mutedConfig)
    expect(existsSync(pluginPath('muted'))).toBe(false)
    expect(readFileSync(goneConfigPath, 'utf-8')).toBe(goneConfig)
    expect(existsSync(pluginPath('gone'))).toBe(false)
    expect(existsSync(join(profilesDir, 'empty', 'config.yaml'))).toBe(false)
    expect(existsSync(pluginPath('empty'))).toBe(false)
    expect(readFileSync(customConfigPath, 'utf-8')).toBe(customConfig)
    expect(readFileSync(customInitPath, 'utf-8')).toBe(customInit)
    expect(existsSync(pluginPath('custom', 'plugin.yaml'))).toBe(false)

    expect(service.remove().state).toBe('not_installed')
    for (const [profile, configPath, model] of installed) {
      expect(existsSync(pluginPath(profile))).toBe(false)
      expect(parse(readFileSync(configPath, 'utf-8'))).toMatchObject({
        model,
        plugins: { enabled: [] }
      })
    }
    expect(readFileSync(customInitPath, 'utf-8')).toBe(customInit)
  })

  it('installs remote hooks across live profiles with idempotency and fail-closed', async () => {
    const remoteHome = '/home/user'
    const hermesHome = `${remoteHome}/.hermes`
    const cfg = (profile: string): string => `${hermesHome}/profiles/${profile}/config.yaml`
    const pluginInit = (profile: string): string =>
      `${hermesHome}/profiles/${profile}/plugins/${HERMES_PLUGIN_NAME}/__init__.py`
    const files = new Map<string, string>([
      [`${hermesHome}/config.yaml`, 'model: "root"\n'],
      [cfg('work'), 'model: "work"\n'],
      [`${hermesHome}/profiles/envonly/.env`, 'HERMES_TEST=1\n'],
      [cfg('gone'), 'model: "gone"\n'],
      [`${hermesHome}/profiles/.deleted/gone`, ''],
      [`${hermesHome}/profiles/empty/notes.txt`, 'not a profile\n']
    ])
    const writes: string[] = []
    const sftp = createMemorySftp(files, {
      onWriteFile: (path) => {
        writes.push(path)
      }
    })

    const service = new HermesHookService()
    const status = await service.installRemote(sftp, remoteHome)

    expect(status.state).toBe('installed')
    expect(files.has(pluginInit('work'))).toBe(true)
    expect(parse(files.get(cfg('work')) ?? '')).toMatchObject({
      model: 'work',
      plugins: { enabled: ['orca-status'] }
    })
    expect(files.has(pluginInit('envonly'))).toBe(true)
    expect(parse(files.get(cfg('envonly')) ?? '')).toMatchObject({
      plugins: { enabled: ['orca-status'] }
    })
    expect(files.get(cfg('gone'))).toBe('model: "gone"\n')
    expect(files.has(pluginInit('gone'))).toBe(false)
    expect(files.has(cfg('empty'))).toBe(false)
    expect(files.has(pluginInit('empty'))).toBe(false)

    writes.length = 0
    const repeat = await service.installRemote(sftp, remoteHome)
    expect(repeat.state).toBe('installed')
    expect(writes).toEqual([])

    const deniedFiles = new Map<string, string>([
      [`${hermesHome}/config.yaml`, 'model: "root"\n'],
      [`${hermesHome}/active_profile`, 'primary\n'],
      [cfg('primary'), 'model: "primary"\n'],
      [cfg('other'), 'model: "other"\n']
    ])
    const deniedSftp = createMemorySftp(deniedFiles, {
      failReaddir: (path) =>
        path === `${hermesHome}/profiles/.deleted`
          ? Object.assign(new Error('EACCES'), { code: 3 })
          : null
    })

    const deniedStatus = await service.installRemote(deniedSftp, remoteHome)
    expect(deniedStatus.state).toBe('installed')
    expect(deniedFiles.has(pluginInit('primary'))).toBe(true)
    expect(parse(deniedFiles.get(cfg('primary')) ?? '')).toMatchObject({
      plugins: { enabled: ['orca-status'] }
    })
    expect(deniedFiles.has(pluginInit('other'))).toBe(false)
    expect(deniedFiles.get(cfg('other'))).toBe('model: "other"\n')
  })
})
