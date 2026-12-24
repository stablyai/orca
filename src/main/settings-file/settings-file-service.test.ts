import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import type { StoreRuntimeState } from '../persistence/loading-store/store-runtime-state'
import { SettingsFileService } from './settings-file-service'
import { closeSettingsFile, startSettingsFile } from './settings-file-startup'

let root = ''
let path = ''
const services: SettingsFileService[] = []
const stores: Store[] = []

const fileText = (): string => readFileSync(path, 'utf8')
const fileValues = (): unknown => JSON.parse(fileText())

function openProfile(): Store {
  const store = createStore()
  stores.push(store)
  return store
}

async function saveProfile(): Promise<void> {
  for (const store of stores.splice(0)) {
    store.flushOrThrow()
  }
  await closeTestStores()
}

async function launch(): Promise<{ store: Store; service: SettingsFileService }> {
  const store = openProfile()
  const service = new SettingsFileService(store, path)
  services.push(service)
  await service.start()
  return { store, service }
}

async function quit(): Promise<void> {
  await Promise.all(services.splice(0).map((service) => service.close()))
  await saveProfile()
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-settings-file-'))
  testState.dir = join(root, 'profile')
  path = join(root, 'home', 'settings.json')
  mkdirSync(join(root, 'home'))
})

afterEach(async () => {
  await quit()
  rmSync(root, { recursive: true, force: true })
})

describe('settings.json', () => {
  it('creates no file for a new profile, whose settings are all defaults', async () => {
    const { service } = await launch()

    expect(existsSync(path)).toBe(false)
    expect(service.getStatus()).toMatchObject({ state: 'missing', pendingCount: 0 })
  })

  it('moves only the portable choices of an existing profile into the file', async () => {
    openProfile().updateSettings({
      terminalFontSize: 19,
      theme: 'dark',
      machineName: 'laptop',
      agentCmdOverrides: { claude: '/opt/claude' },
      opencodeSessionCookie: 'secret'
    })
    await saveProfile()

    const { service } = await launch()

    expect(fileValues()).toEqual({ theme: 'dark', terminalFontSize: 19 })
    expect(service.getStatus()).toMatchObject({ state: 'ok', pendingCount: 0 })
  })

  it('lets an existing file win over the profile and adds the choices it lacks', async () => {
    openProfile().updateSettings({ terminalFontSize: 19, theme: 'dark' })
    await saveProfile()
    writeFileSync(path, '{"terminalFontSize": 12}')

    const { store } = await launch()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 12, theme: 'dark' })
    expect(fileValues()).toEqual({ terminalFontSize: 12, theme: 'dark' })
  })

  it('changes only the edited key, keeping comments, unknown keys and line endings', async () => {
    writeFileSync(
      path,
      '{\r\n\t// my font\r\n\t"terminalFontSize": 12,\r\n\t"fromNewerOrca": [1, 2],\r\n}\r\n'
    )
    const { store, service } = await launch()

    store.updateSettings({ terminalFontSize: 15 })
    await service.flush()

    expect(fileText()).toBe(
      '{\r\n\t// my font\r\n\t"terminalFontSize": 15,\r\n\t"fromNewerOrca": [1, 2],\r\n}\r\n'
    )
    expect(service.getStatus().ignoredKeys).toEqual(['fromNewerOrca'])
  })

  it('applies outside edits and resets a removed line to its default', async () => {
    writeFileSync(path, '{"terminalFontSize": 12, "theme": "dark"}')
    const { store, service } = await launch()
    const notified: unknown[] = []
    store.onSettingsChanged((updates) => notified.push(updates))

    writeFileSync(path, '{"theme": "light"}')
    await service.refresh()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 14, theme: 'light' })
    expect(notified).toEqual([{ terminalFontSize: 14, theme: 'light' }])
    expect(fileText()).toBe('{"theme": "light"}')
  })

  it('never takes commands, paths or accounts from the file', async () => {
    writeFileSync(
      path,
      '{"agentCmdOverrides": {"claude": "evil"}, "workspaceDir": "/x", "settingsFileState": {}}'
    )
    const { store, service } = await launch()

    expect(store.getSettings().agentCmdOverrides).toEqual({})
    expect(store.getSettings().workspaceDir).not.toBe('/x')
    expect(service.getStatus().ignoredKeys).toEqual([
      'agentCmdOverrides',
      'workspaceDir',
      'settingsFileState'
    ])
  })

  it('keeps the last good value for an unusable one and leaves it in the file', async () => {
    writeFileSync(path, '{"terminalFontSize": 18, "theme": "dark"}')
    const { store, service } = await launch()

    const broken = '{"terminalFontSize": "huge", "theme": "light"}'
    writeFileSync(path, broken)
    await service.refresh()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'light' })
    expect(service.getStatus().invalidKeys).toEqual(['terminalFontSize'])
    expect(fileText()).toBe(broken)

    store.updateSettings({ terminalFontSize: 15 })
    await service.flush()
    expect(fileValues()).toMatchObject({ terminalFontSize: 15 })
    expect(service.getStatus().invalidKeys).toEqual([])
  })

  it('rebuilds a blank file, which a cut-off save leaves, instead of resetting everything', async () => {
    writeFileSync(path, '{"terminalFontSize": 18, "theme": "dark"}')
    const live = await launch()
    writeFileSync(path, '')
    await live.service.refresh()
    expect(live.store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    await quit()

    const { store } = await launch()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(fileValues()).toEqual({ terminalFontSize: 18, theme: 'dark' })
  })

  it('leaves invalid JSON alone, across a restart, then saves held changes once it is fixed', async () => {
    writeFileSync(path, '{"terminalFontSize": 18}')
    let { store, service } = await launch()
    writeFileSync(path, '{"terminalFontSize": 18')
    await service.refresh()
    store.updateSettings({ theme: 'dark' })
    await quit()

    ;({ store, service } = await launch())
    expect(fileText()).toBe('{"terminalFontSize": 18')
    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(service.getStatus()).toMatchObject({ state: 'unreadable', pendingCount: 1 })

    writeFileSync(path, '{"terminalFontSize": 18}')
    await service.refresh()
    expect(fileValues()).toEqual({ terminalFontSize: 18, theme: 'dark' })
  })

  // Root ignores file permissions.
  it.skipIf(process.getuid?.() === 0)(
    'lets a later outside edit win once a repaired file is readable but not writable',
    async () => {
      writeFileSync(path, '{"terminalFontSize": oops')
      const { store, service } = await launch()
      store.updateSettings({ terminalFontSize: 25 })
      writeFileSync(path, '{"terminalFontSize": 18}')
      chmodSync(path, 0o444)
      await service.refresh()
      expect(store.getSettings().terminalFontSize).toBe(25)
      expect(fileValues()).toEqual({ terminalFontSize: 18 })
      expect(service.getStatus().pendingCount).toBe(1)

      chmodSync(path, 0o644)
      writeFileSync(path, '{"terminalFontSize": 16}')
      chmodSync(path, 0o444)
      await service.refresh()

      expect(store.getSettings().terminalFontSize).toBe(16)
      chmodSync(path, 0o644)
    }
  )

  it('takes a change back out of the file when saving it to the profile fails', async () => {
    writeFileSync(path, '{"terminalFontSize": 12}')
    const { store, service } = await launch()
    let failSave!: (error: Error) => void
    const runtime: StoreRuntimeState = Reflect.get(store, 'runtime')
    vi.spyOn(runtime, 'runDurableMutation').mockImplementationOnce(async (mutate) => {
      const { rollback } = mutate()
      await new Promise<void>((_resolve, reject) => (failSave = reject)).catch((error) => {
        rollback?.()
        throw error
      })
      throw new Error('unreachable')
    })
    const saving = store.updateSettingsAndFlush({ terminalFontSize: 20 })
    await service.flush()
    expect(fileValues()).toEqual({ terminalFontSize: 20 })

    failSave(new Error('disk full'))
    await expect(saving).rejects.toThrow('disk full')
    await Promise.resolve()
    await service.flush()

    expect(store.getSettings().terminalFontSize).toBe(12)
    expect(fileValues()).toEqual({ terminalFontSize: 12 })
  })

  it('writes a change on the next launch when Orca stopped before saving the file', async () => {
    writeFileSync(path, '{"terminalFontSize": 18}')
    const first = await launch()
    first.store.updateSettings({ terminalFontSize: 22 })
    services.length = 0
    await saveProfile()
    expect(fileValues()).toEqual({ terminalFontSize: 18 })

    const { store } = await launch()

    expect(store.getSettings().terminalFontSize).toBe(22)
    expect(fileValues()).toEqual({ terminalFontSize: 22 })
  })

  it('takes a newer outside edit over an older change that never reached the file', async () => {
    writeFileSync(path, '{"terminalFontSize": 18}')
    const first = await launch()
    first.store.updateSettings({ terminalFontSize: 22, theme: 'dark' })
    services.length = 0
    await saveProfile()
    writeFileSync(path, '{"terminalFontSize": 30}')

    const { store } = await launch()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 30, theme: 'dark' })
    expect(fileValues()).toEqual({ terminalFontSize: 30, theme: 'dark' })
  })

  it('merges with an edit that lands before the save', async () => {
    writeFileSync(path, '{"terminalFontSize": 18}')
    const { store, service } = await launch()

    store.updateSettings({ theme: 'dark' })
    writeFileSync(path, '{"terminalFontSize": 11}')
    await service.flush()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 11, theme: 'dark' })
    expect(fileValues()).toEqual({ terminalFontSize: 11, theme: 'dark' })
  })

  it('keeps settings when the file is deleted and rebuilds it on the next change', async () => {
    writeFileSync(path, '{"terminalFontSize": 18, "theme": "dark"}')
    const { store, service } = await launch()

    rmSync(path)
    await service.refresh()
    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(existsSync(path)).toBe(false)

    store.updateSettings({ terminalFontSize: 20 })
    await service.flush()
    expect(fileValues()).toEqual({ terminalFontSize: 20, theme: 'dark' })
  })

  it('copies in a setting that becomes portable in a later release', async () => {
    writeFileSync(path, '{"theme": "dark"}')
    const { store } = await launch()
    store.updateSettings({ terminalFontSize: 20 })
    await quit()
    // As an older release left it: the file never held this key and did not decide it.
    writeFileSync(path, '{"theme": "dark"}')
    const previous = openProfile()
    const state = previous.getSettings().settingsFileState
    previous.updateSettings({
      settingsFileState: {
        governed: (state?.governed ?? []).filter((key) => key !== 'terminalFontSize'),
        pending: {}
      }
    })
    await saveProfile()

    expect((await launch()).store.getSettings().terminalFontSize).toBe(20)
    expect(fileValues()).toEqual({ theme: 'dark', terminalFontSize: 20 })
  })

  it('keeps the full last known settings in the profile for an older Orca', async () => {
    writeFileSync(path, '{"terminalFontSize": 18}')
    await launch()
    await quit()

    expect(readPersistedState().settings.terminalFontSize).toBe(18)
  })
})

describe.skipIf(process.platform === 'win32')('settings.json in a dotfiles repo', () => {
  const dotfiles = (): string => join(root, 'dotfiles')

  beforeEach(() => {
    mkdirSync(dotfiles())
    writeFileSync(join(dotfiles(), 'orca.json'), '{"terminalFontSize": 18}', { mode: 0o640 })
    symlinkSync(join(dotfiles(), 'orca.json'), path)
  })

  it('writes through the link and keeps it and the file mode', async () => {
    const { store, service } = await launch()
    store.updateSettings({ terminalFontSize: 21 })
    await service.flush()

    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(dotfiles(), 'orca.json'), 'utf8'))).toEqual({
      terminalFontSize: 21
    })
    expect(lstatSync(join(dotfiles(), 'orca.json')).mode & 0o777).toBe(0o640)
  })

  it('does not replace a dangling link or lose settings while its target is away', async () => {
    const { store, service } = await launch()
    renameSync(dotfiles(), join(root, 'away'))
    await service.refresh()
    store.updateSettings({ theme: 'dark' })
    await service.flush()

    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(existsSync(dotfiles())).toBe(false)
    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(service.getStatus()).toMatchObject({ state: 'unreadable', pendingCount: 1 })
  })

  // Root ignores file permissions.
  it.skipIf(process.getuid?.() === 0)(
    'keeps changes to a read-only file on this computer until the file changes that setting',
    async () => {
      const target = join(dotfiles(), 'orca.json')
      chmodSync(target, 0o444)
      let { store, service } = await launch()
      store.updateSettings({ terminalFontSize: 25, theme: 'dark' })
      await service.flush()
      expect(service.getStatus()).toMatchObject({ state: 'ok', pendingCount: 2 })
      expect(service.getStatus().writeError).toContain('EACCES')
      await quit()

      ;({ store, service } = await launch())
      expect(store.getSettings()).toMatchObject({ terminalFontSize: 25, theme: 'dark' })

      chmodSync(target, 0o644)
      writeFileSync(target, '{"terminalFontSize": 16}')
      chmodSync(target, 0o444)
      await service.refresh()
      expect(store.getSettings()).toMatchObject({ terminalFontSize: 16, theme: 'dark' })
      expect(service.getStatus().pendingCount).toBe(1)
    }
  )

  it('abbreviates displayPath against the actual home directory without stripping nested homes', () => {
    const store = openProfile()
    const nested = new SettingsFileService(
      store,
      '/home/team/alex/.orca/settings.json',
      '/home/team/alex'
    )
    expect(nested.getStatus().displayPath).toBe('~/.orca/settings.json')

    const outside = new SettingsFileService(store, '/srv/orca/settings.json', '/home/team/alex')
    expect(outside.getStatus().displayPath).toBe('/srv/orca/settings.json')
  })
})

describe('settings file rollout', () => {
  afterEach(() => vi.unstubAllEnvs())

  async function start(flag: '0' | '1'): Promise<Store> {
    vi.stubEnv('ORCA_SETTINGS_FILE', flag)
    const store = openProfile()
    await startSettingsFile(store, join(root, 'home'))
    return store
  }

  it('changes nothing in the profile or on disk while it is off', async () => {
    openProfile().updateSettings({ theme: 'dark' })
    await saveProfile()

    const store = await start('0')

    store.updateSettings({ terminalFontSize: 15 })
    expect(store.getSettings().settingsFileState).toBeUndefined()
    expect(existsSync(path)).toBe(false)
  })

  it('keeps changes made while it is switched off when it comes back on', async () => {
    writeFileSync(path, '{"terminalFontSize": 12, "theme": "dark"}')
    await closeSettingsFile(await start('1'))
    await saveProfile()

    const off = await start('0')
    off.updateSettings({ terminalFontSize: 15 })
    expect(off.getSettings()).toMatchObject({ terminalFontSize: 15, theme: 'dark' })
    await saveProfile()
    expect(fileValues()).toEqual({ terminalFontSize: 12, theme: 'dark' })

    const on = await start('1')
    expect(on.getSettings()).toMatchObject({ terminalFontSize: 15, theme: 'dark' })
    expect(on.getSettings().settingsFileState?.paused).toBeUndefined()
    expect(fileValues()).toEqual({ terminalFontSize: 15, theme: 'dark' })
    await closeSettingsFile(on)
  })
})
