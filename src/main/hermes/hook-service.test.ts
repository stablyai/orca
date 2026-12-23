import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import { HermesHookService } from './hook-service'
import { HERMES_PLUGIN_MARKER, HERMES_PLUGIN_NAME } from './hermes-managed-plugin-source'
import { publishHermesSessionToolEnv } from './hermes-session-tool-env'

function createMemorySftp(
  files: Map<string, string>,
  hooks?: { onWriteFile?: (path: string) => void }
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

  it("covers the active profile a bot runs, and leaves other profiles' choices alone", async () => {
    const root = makeTempHome()
    const profile = (name: string) => join(root, 'profiles', name)
    const userInit = '# user-owned plugin\n'
    const disabled = `plugins:\n  enabled: [${HERMES_PLUGIN_NAME}]\n  disabled: [${HERMES_PLUGIN_NAME}]\n`
    for (const name of ['soros', 'other', 'off', 'mine']) {
      mkdirSync(profile(name), { recursive: true })
    }
    writeFileSync(join(root, 'active_profile'), '\uFEFFsoros\r\n')
    writeFileSync(join(profile('soros'), 'config.yaml'), 'model: x\n')
    const service = new HermesHookService()
    const bot = () =>
      publishHermesSessionToolEnv({
        env: { HERMES_HOME: root },
        providerSessionId: 'local-abc',
        values: {},
        live: () => true,
        mustReach: true,
        agentVersion: '0.23.0'
      })

    const readSorosFiles = () =>
      [
        join(profile('soros'), 'config.yaml'),
        join(profile('soros'), 'plugins', HERMES_PLUGIN_NAME, '__init__.py')
      ].map((path) => readFileSync(path, 'utf-8'))

    await service.install()
    const files = readSorosFiles()
    expect(parse(files[0])).toMatchObject({
      model: 'x',
      plugins: { enabled: [HERMES_PLUGIN_NAME] },
      terminal: { client_env_passthrough: expect.arrayContaining(['ORCA_AGENT_PANE']) }
    })
    // Past the hooks check, the bot stops only on this Hermes being too old.
    await expect(bot()).rejects.toMatchObject({ installation: { minimumVersion: '0.23.1' } })
    await service.install()
    expect(readSorosFiles()).toEqual(files)
    expect(existsSync(join(profile('other'), 'plugins'))).toBe(false)

    service.remove()
    expect(existsSync(join(profile('soros'), 'plugins', HERMES_PLUGIN_NAME))).toBe(false)
    await expect(bot()).rejects.toMatchObject({ reason: 'botToolsNeedStatusHooks' })

    // A user's own plugin or their disable in the active profile is kept.
    writeFileSync(join(root, 'active_profile'), 'mine')
    mkdirSync(join(profile('mine'), 'plugins', HERMES_PLUGIN_NAME), { recursive: true })
    writeFileSync(join(profile('mine'), 'plugins', HERMES_PLUGIN_NAME, '__init__.py'), userInit)
    await service.install()
    expect(
      readFileSync(join(profile('mine'), 'plugins', HERMES_PLUGIN_NAME, '__init__.py'), 'utf-8')
    ).toBe(userInit)
    expect(existsSync(join(profile('mine'), 'config.yaml'))).toBe(false)
    writeFileSync(join(root, 'active_profile'), 'off')
    writeFileSync(join(profile('off'), 'config.yaml'), disabled)
    await service.install()
    expect(readFileSync(join(profile('off'), 'config.yaml'), 'utf-8')).toBe(disabled)
    expect(existsSync(join(profile('off'), 'plugins'))).toBe(false)
  })

  it('covers the profile the Hermes Arguments run, and only a live one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = makeTempHome()
    const profile = (name: string) => join(root, 'profiles', name)
    for (const name of ['work', 'ghost']) {
      mkdirSync(profile(name), { recursive: true })
    }
    writeFileSync(join(profile('work'), 'config.yaml'), 'model: x\n')
    const installWith = (args: string) =>
      new HermesHookService().install({ launchSettings: { agentDefaultArgs: { hermes: args } } })
    const plugin = (name: string) => join(profile(name), 'plugins', HERMES_PLUGIN_NAME)

    await installWith('--yolo -p work')
    const files = [join(profile('work'), 'config.yaml'), join(plugin('work'), '__init__.py')].map(
      (path) => readFileSync(path, 'utf-8')
    )
    expect(parse(files[0])).toMatchObject({ plugins: { enabled: [HERMES_PLUGIN_NAME] } })
    // A second pass, and one after the Arguments move on, keeps the copy as it is.
    await installWith('--yolo -p work')
    await installWith('')
    expect(
      [join(profile('work'), 'config.yaml'), join(plugin('work'), '__init__.py')].map((path) =>
        readFileSync(path, 'utf-8')
      )
    ).toEqual(files)

    // Hermes would refuse these, so Orca writes nothing for them.
    for (const args of ['-p ghost', '-p missing', '-p "Bad Name"', '-p "']) {
      await installWith(args)
    }
    expect(existsSync(join(profile('ghost'), 'plugins'))).toBe(false)
    expect(existsSync(join(profile('ghost'), 'config.yaml'))).toBe(false)
    expect(existsSync(profile('missing'))).toBe(false)

    new HermesHookService().remove()
    expect(existsSync(plugin('work'))).toBe(false)
    warn.mockRestore()
  })

  it('reports an error when a managed named profile config.yaml cannot be parsed', async () => {
    const root = makeTempHome()
    const work = join(root, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

    await new HermesHookService().install({ launchSettings })
    const pluginDir = join(work, 'plugins', HERMES_PLUGIN_NAME)
    expect(existsSync(join(pluginDir, '__init__.py'))).toBe(true)

    writeFileSync(join(work, 'config.yaml'), 'model: [\n')
    const status = new HermesHookService().remove({ launchSettings })

    expect(status.state).toBe('error')
    expect(status.managedHooksPresent).toBe(true)
    expect(status.detail).toContain(work)
    expect(existsSync(pluginDir)).toBe(true)
  })

  it('reports an error when a managed named profile plugin marker file cannot be read', async () => {
    const root = makeTempHome()
    const work = join(root, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

    await new HermesHookService().install({ launchSettings })
    const pluginDir = join(work, 'plugins', HERMES_PLUGIN_NAME)
    expect(existsSync(join(pluginDir, 'plugin.yaml'))).toBe(true)

    // A directory where the marker file belongs makes the marker unreadable (not absent).
    rmSync(join(pluginDir, 'plugin.yaml'), { force: true })
    mkdirSync(join(pluginDir, 'plugin.yaml'))
    const status = new HermesHookService().remove({ launchSettings })

    expect(status.state).toBe('error')
    expect(status.managedHooksPresent).toBe(true)
    expect(status.detail).toContain(work)
    expect(existsSync(pluginDir)).toBe(true)
  })

  it('reports an error when install cannot refresh a managed named profile', async () => {
    const root = makeTempHome()
    const work = join(root, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

    await new HermesHookService().install({ launchSettings })

    writeFileSync(join(work, 'config.yaml'), 'model: [\n')
    const status = await new HermesHookService().install({ launchSettings })

    expect(status.state).toBe('error')
    expect(status.managedHooksPresent).toBe(true)
    expect(status.detail).toContain(work)
  })

  it.skipIf(process.platform === 'win32')(
    'reports an error when a managed profile home cannot be inspected',
    async () => {
      const root = makeTempHome()
      const work = join(root, 'profiles', 'work')
      mkdirSync(work, { recursive: true })
      writeFileSync(join(work, 'config.yaml'), 'model: x\n')
      const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

      await new HermesHookService().install({ launchSettings })

      // A self-loop symlink fails both the marker read and statSync with a non-missing
      // error; the profile must be reported, not silently dropped as absent.
      rmSync(work, { recursive: true, force: true })
      symlinkSync(work, work, 'dir')
      const status = new HermesHookService().remove({ launchSettings })

      expect(status.state).toBe('error')
      expect(status.managedHooksPresent).toBe(true)
      expect(status.detail).toContain(work)
    }
  )

  it('reports an error when the Hermes profiles directory cannot be listed', async () => {
    const root = makeTempHome()
    const work = join(root, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

    await new HermesHookService().install({ launchSettings })

    // A file where the profiles directory belongs makes discovery fail (not absent).
    rmSync(join(root, 'profiles'), { recursive: true, force: true })
    writeFileSync(join(root, 'profiles'), 'not a directory', 'utf-8')
    const status = new HermesHookService().remove({ launchSettings })

    expect(status.state).toBe('error')
    expect(status.managedHooksPresent).toBe(true)
    expect(status.detail).toContain(join(root, 'profiles'))
  })

  it('removes cleanly when the Hermes profiles directory is absent', async () => {
    const root = makeTempHome()
    writeFileSync(join(root, 'config.yaml'), 'model: x\n')

    await new HermesHookService().install()
    const status = new HermesHookService().remove()

    expect(status.state).toBe('not_installed')
    expect(status.managedHooksPresent).toBe(false)
  })

  it("covers the sibling profile the Arguments run from a HERMES_HOME pinned to a profile, not the root's sticky one", async () => {
    const root = makeTempHome()
    const profile = (name: string) => join(root, 'profiles', name)
    const plugin = (name: string) => join(profile(name), 'plugins', HERMES_PLUGIN_NAME)
    for (const name of ['sticky', 'work', 'other']) {
      mkdirSync(profile(name), { recursive: true })
      writeFileSync(join(profile(name), 'config.yaml'), 'model: x\n')
    }
    writeFileSync(join(root, 'active_profile'), 'other\n')
    process.env.HERMES_HOME = profile('sticky')
    const launchSettings = { agentDefaultArgs: { hermes: '-p work' } }

    await new HermesHookService().install({ launchSettings })

    expect(parse(readFileSync(join(profile('work'), 'config.yaml'), 'utf-8'))).toMatchObject({
      plugins: { enabled: [HERMES_PLUGIN_NAME] }
    })
    expect(readFileSync(join(plugin('work'), '__init__.py'), 'utf-8')).toContain(
      HERMES_PLUGIN_MARKER
    )
    expect(existsSync(join(profile('sticky'), 'profiles'))).toBe(false)
    expect(existsSync(plugin('other'))).toBe(false)

    new HermesHookService().remove({ launchSettings })
    expect(existsSync(plugin('work'))).toBe(false)
    expect(existsSync(plugin('sticky'))).toBe(false)
  })

  it("covers the Hermes root the agent's own launch env pins, and removes those copies under the same settings", async () => {
    const processHome = makeTempHome()
    const pinnedRoot = makeTempHome()
    process.env.HERMES_HOME = processHome
    const work = join(pinnedRoot, 'profiles', 'work')
    mkdirSync(work, { recursive: true })
    writeFileSync(join(work, 'config.yaml'), 'model: x\n')
    const launchSettings = {
      agentDefaultArgs: { hermes: '-p work' },
      agentDefaultEnv: { hermes: { HERMES_HOME: pinnedRoot } }
    }
    const homes = [processHome, pinnedRoot, work]
    const readHomes = () =>
      homes.flatMap((home) =>
        [join(home, 'config.yaml'), join(home, 'plugins', HERMES_PLUGIN_NAME, '__init__.py')].map(
          (path) => readFileSync(path, 'utf-8')
        )
      )

    await new HermesHookService().install({ launchSettings })
    const files = readHomes()
    for (const home of homes) {
      expect(parse(readFileSync(join(home, 'config.yaml'), 'utf-8'))).toMatchObject({
        plugins: { enabled: [HERMES_PLUGIN_NAME] }
      })
    }
    await new HermesHookService().install({ launchSettings })
    expect(readHomes()).toEqual(files)

    new HermesHookService().remove({ launchSettings })
    for (const home of homes) {
      expect(existsSync(join(home, 'plugins', HERMES_PLUGIN_NAME))).toBe(false)
      expect(
        parse(readFileSync(join(home, 'config.yaml'), 'utf-8'))?.plugins?.enabled ?? []
      ).not.toContain(HERMES_PLUGIN_NAME)
    }
  })

  it('creates nothing where the launch env pins a Hermes home that does not exist', async () => {
    const processHome = makeTempHome()
    const missing = join(processHome, 'missing-hermes')
    await new HermesHookService().install({
      launchSettings: { agentDefaultEnv: { hermes: { HERMES_HOME: missing } } }
    })
    expect(existsSync(join(processHome, 'plugins', HERMES_PLUGIN_NAME))).toBe(true)
    expect(existsSync(missing)).toBe(false)
  })

  it('installs the plugin files into an active profile that already enables orca-status', async () => {
    const root = makeTempHome()
    const home = join(root, 'profiles', 'soros')
    const pluginDir = join(home, 'plugins', HERMES_PLUGIN_NAME)
    mkdirSync(home, { recursive: true })
    writeFileSync(join(root, 'active_profile'), 'soros\n')
    writeFileSync(join(home, 'config.yaml'), `plugins:\n  enabled: [${HERMES_PLUGIN_NAME}]\n`)

    await new HermesHookService().install()

    for (const fileName of ['__init__.py', 'plugin.yaml']) {
      expect(readFileSync(join(pluginDir, fileName), 'utf-8')).toContain(HERMES_PLUGIN_MARKER)
    }
    expect(parse(readFileSync(join(home, 'config.yaml'), 'utf-8'))).toMatchObject({
      plugins: { enabled: [HERMES_PLUGIN_NAME] },
      terminal: { client_env_passthrough: expect.arrayContaining(['ORCA_AGENT_PANE']) }
    })

    // A terminal section Orca cannot edit safely must not keep the plugin out.
    const anchored = join(root, 'profiles', 'anchored')
    const anchoredConfig = `plugins:\n  enabled: [${HERMES_PLUGIN_NAME}]\nterminal: &t\n  cwd: .\n`
    mkdirSync(anchored, { recursive: true })
    writeFileSync(join(anchored, 'config.yaml'), anchoredConfig)
    writeFileSync(join(root, 'active_profile'), 'anchored\n')
    await new HermesHookService().install()
    expect(
      readFileSync(join(anchored, 'plugins', HERMES_PLUGIN_NAME, '__init__.py'), 'utf-8')
    ).toContain(HERMES_PLUGIN_MARKER)
    expect(readFileSync(join(anchored, 'config.yaml'), 'utf-8')).toBe(anchoredConfig)
  })

  it('covers the active profile of a remote Hermes too', async () => {
    const profiles = '/home/user/.hermes/profiles'
    const files = new Map<string, string>([
      ['/home/user/.hermes/active_profile', 'Soros\n'],
      [`${profiles}/soros/config.yaml`, 'model: x\n'],
      [`${profiles}/other/config.yaml`, 'model: y\n']
    ])
    const service = new HermesHookService()

    const status = await service.installRemote(createMemorySftp(files), '/home/user')

    expect(status.state).toBe('installed')
    expect(parse(files.get(`${profiles}/soros/config.yaml`) ?? '')).toMatchObject({
      plugins: { enabled: [HERMES_PLUGIN_NAME] }
    })
    expect(files.get(`${profiles}/soros/plugins/${HERMES_PLUGIN_NAME}/__init__.py`)).toContain(
      HERMES_PLUGIN_MARKER
    )
    const firstPass = new Map(files)
    await expect(
      service.installRemote(createMemorySftp(files), '/home/user')
    ).resolves.toMatchObject({ state: 'installed' })
    expect(files).toEqual(firstPass)
    expect(files.get(`${profiles}/other/config.yaml`)).toBe('model: y\n')
    expect(files.has(`${profiles}/other/plugins/${HERMES_PLUGIN_NAME}/__init__.py`)).toBe(false)
  })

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

  it('reports contention without clobbering when remote config.yaml keeps changing', async () => {
    const remoteHome = '/home/user'
    const configPath = `${remoteHome}/.hermes/config.yaml`
    const files = new Map<string, string>([[configPath, 'plugins:\nmodel: "v0"\n']])
    let version = 0
    const sftp = createMemorySftp(files, {
      onWriteFile(path) {
        if (path.startsWith(`${remoteHome}/.hermes/.`) && path.endsWith('.tmp')) {
          version += 1
          files.set(configPath, `plugins:\nmodel: "v${version}"\n`)
        }
      }
    })

    const service = new HermesHookService()
    const status = await service.installRemote(sftp, remoteHome)

    expect(status.state).toBe('error')
    expect(status.detail).toContain('kept changing')
    expect(status.managedHooksPresent).toBe(true)
    expect(files.get(configPath)).toBe(`plugins:\nmodel: "v${version}"\n`)
  })
})
