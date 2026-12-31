import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as directoryWatch from '../filesystem/directory-entry-watch'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import type { Store } from '../persistence/loading-store/store'
import { PORTABLE_SETTING_KEYS } from '#shared/settings/settings-file/portable-settings'
import { parseSettingsFile } from './settings-file-document'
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

    expect(fileValues()).toEqual({ 'appearance.theme': 'dark', 'terminal.fontSize': 19 })
    expect(service.getStatus()).toMatchObject({ state: 'ok', pendingCount: 0 })
  })

  it('lets an existing file win over the profile and adds the choices it lacks', async () => {
    openProfile().updateSettings({ terminalFontSize: 19, theme: 'dark' })
    await saveProfile()
    writeFileSync(path, '{"terminal.fontSize": 12}')

    const { store } = await launch()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 12, theme: 'dark' })
    expect(fileValues()).toEqual({ 'terminal.fontSize': 12, 'appearance.theme': 'dark' })
  })

  it('changes only the edited key, keeping comments, unknown keys and line endings', async () => {
    writeFileSync(
      path,
      '{\r\n\t// my font\r\n\t"terminal.fontSize": 12,\r\n\t"fromNewerOrca": [1, 2],\r\n}\r\n'
    )
    const { store, service } = await launch()

    store.updateSettings({ terminalFontSize: 15 })
    await service.flush()

    expect(fileText()).toBe(
      '{\r\n\t// my font\r\n\t"terminal.fontSize": 15,\r\n\t"fromNewerOrca": [1, 2],\r\n}\r\n'
    )
    expect(service.getStatus().ignoredKeys).toEqual(['fromNewerOrca'])
  })

  it('leaves valid JSON when the last setting of a file with trailing commas is cleared', async () => {
    writeFileSync(path, '{\n  "editor.fontSize": 20, // big, bold\n}\n')
    const { store, service } = await launch()

    store.updateSettings({ editorFontSize: undefined })
    await service.flush()

    expect(fileText()).toBe('{\n   // big, bold\n}\n')
    expect(service.getStatus()).toMatchObject({ state: 'ok', pendingCount: 0 })
    store.updateSettings({ terminalFontSize: 15 })
    await service.flush()
    expect(parseSettingsFile(fileText())).toEqual({
      ok: true,
      entries: new Map([['terminal.fontSize', 15]])
    })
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
    writeFileSync(path, '{"terminal.fontSize": 18, "appearance.theme": "dark"}')
    const { store, service } = await launch()

    const broken = '{"terminal.fontSize": "huge", "appearance.theme": "light"}'
    writeFileSync(path, broken)
    await service.refresh()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'light' })
    expect(service.getStatus().invalidKeys).toEqual(['terminal.fontSize'])
    expect(fileText()).toBe(broken)

    store.updateSettings({ terminalFontSize: 15 })
    await service.flush()
    expect(fileValues()).toMatchObject({ 'terminal.fontSize': 15 })
    expect(service.getStatus().invalidKeys).toEqual([])
  })

  it('rebuilds a blank file, which a cut-off save leaves, instead of resetting everything', async () => {
    writeFileSync(path, '{"terminal.fontSize": 18, "appearance.theme": "dark"}')
    const live = await launch()
    writeFileSync(path, '')
    await live.service.refresh()
    expect(live.store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    await quit()

    const { store } = await launch()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(fileValues()).toEqual({ 'terminal.fontSize': 18, 'appearance.theme': 'dark' })
  })

  it('leaves invalid JSON alone, across a restart, then saves held changes once it is fixed', async () => {
    writeFileSync(path, '{"terminal.fontSize": 18}')
    let { store, service } = await launch()
    writeFileSync(path, '{"terminal.fontSize": 18')
    await service.refresh()
    store.updateSettings({ theme: 'dark' })
    await quit()

    ;({ store, service } = await launch())
    expect(fileText()).toBe('{"terminal.fontSize": 18')
    expect(store.getSettings()).toMatchObject({ terminalFontSize: 18, theme: 'dark' })
    expect(service.getStatus()).toMatchObject({ state: 'unreadable', pendingCount: 1 })

    writeFileSync(path, '{"terminal.fontSize": 18}')
    await service.refresh()
    expect(fileValues()).toEqual({ 'terminal.fontSize': 18, 'appearance.theme': 'dark' })
  })

  it('takes a change back out of the file when saving it to the profile fails', async () => {
    writeFileSync(path, '{"terminal.fontSize": 12}')
    const { store, service } = await launch()
    let failSave!: (error: Error) => void
    vi.spyOn(store.parts.writes, 'runDurableMutation').mockImplementationOnce(async (mutate) => {
      const { rollback } = mutate()
      await new Promise<void>((_resolve, reject) => (failSave = reject)).catch((error) => {
        rollback?.()
        throw error
      })
      throw new Error('unreachable')
    })
    const saving = store.updateSettingsAndFlush({ terminalFontSize: 20 })
    await service.flush()
    expect(fileValues()).toEqual({ 'terminal.fontSize': 20 })

    failSave(new Error('disk full'))
    await expect(saving).rejects.toThrow('disk full')
    await Promise.resolve()
    await service.flush()

    expect(store.getSettings().terminalFontSize).toBe(12)
    expect(fileValues()).toEqual({ 'terminal.fontSize': 12 })
  })

  it('writes a change on the next launch when Orca stopped before saving the file', async () => {
    writeFileSync(path, '{"terminal.fontSize": 18}')
    const first = await launch()
    first.store.updateSettings({ terminalFontSize: 22 })
    services.length = 0
    await saveProfile()
    expect(fileValues()).toEqual({ 'terminal.fontSize': 18 })

    const { store } = await launch()

    expect(store.getSettings().terminalFontSize).toBe(22)
    expect(fileValues()).toEqual({ 'terminal.fontSize': 22 })
  })

  it('merges with an edit that lands before the save', async () => {
    writeFileSync(path, '{"terminal.fontSize": 18}')
    const { store, service } = await launch()

    store.updateSettings({ theme: 'dark' })
    writeFileSync(path, '{"terminal.fontSize": 11}')
    await service.flush()

    expect(store.getSettings()).toMatchObject({ terminalFontSize: 11, theme: 'dark' })
    expect(fileValues()).toEqual({ 'terminal.fontSize': 11, 'appearance.theme': 'dark' })
  })
})

// The first builds with the file wrote Orca's own keys and values.
describe('settings.json with old names', () => {
  const oldFile = [
    '{',
    '  // my font',
    '  "terminalFontSize": 18, // big',
    '  "skipDeleteWorktreeConfirm": true,',
    '  "fromNewerOrca": 1,',
    '  "ctrlTabOrderMode": "sequential",',
    '  "defaultTuiAgent": "blank",',
    '}',
    ''
  ].join('\n')
  const upgraded = {
    terminalFontSize: 18,
    skipDeleteWorktreeConfirm: true,
    ctrlTabOrderMode: 'sequential',
    defaultTuiAgent: 'blank'
  }

  /** The profile as an older build left it after applying the file. */
  async function openedByOlderBuild(): Promise<void> {
    openProfile().updateSettings({
      terminalFontSize: 18,
      skipDeleteWorktreeConfirm: true,
      ctrlTabOrderMode: 'sequential',
      defaultTuiAgent: 'blank',
      settingsFileState: { governed: [...PORTABLE_SETTING_KEYS], pending: {} }
    })
    await saveProfile()
  }

  it('renames the lines where they stand and changes no setting', async () => {
    await openedByOlderBuild()
    writeFileSync(path, oldFile)
    const { store, service } = await launch()

    expect(store.getSettings()).toMatchObject(upgraded)
    expect(fileText()).toBe(
      [
        '{',
        '  // my font',
        '  "terminal.fontSize": 18, // big',
        '  "confirm.deleteWorkspace": false,',
        '  "fromNewerOrca": 1,',
        '  "tab.switchOrder": "position",',
        '  "agents.defaultAgent": "none",',
        '}',
        ''
      ].join('\n')
    )
    expect(service.getStatus()).toMatchObject({
      state: 'ok',
      pendingCount: 0,
      ignoredKeys: ['fromNewerOrca'],
      invalidKeys: []
    })
    await quit()
    expect((await launch()).store.getSettings()).toMatchObject(upgraded)
  })
})

describe.skipIf(process.platform === 'win32')('settings.json in a dotfiles repo', () => {
  const dotfiles = (): string => join(root, 'dotfiles')

  beforeEach(() => {
    mkdirSync(dotfiles())
    const target = join(dotfiles(), 'orca.json')
    writeFileSync(target, '{"terminal.fontSize": 18}')
    chmodSync(target, 0o640)
    symlinkSync(target, path)
  })

  it('follows a replaced directory link and watches the new target', async () => {
    const gen1 = join(root, 'gen1')
    const gen2 = join(root, 'gen2')
    const current = join(root, 'current')
    mkdirSync(gen1)
    mkdirSync(gen2)
    writeFileSync(join(gen1, 'settings.json'), '{"terminal.fontSize": 18}')
    writeFileSync(join(gen2, 'settings.json'), '{"terminal.fontSize": 22}')
    symlinkSync(gen1, current)
    path = join(current, 'settings.json')
    const watches = new Map<
      string,
      { change: (name: string | null) => void; close: ReturnType<typeof vi.fn> }
    >()
    const spy = vi
      .spyOn(directoryWatch, 'watchDirectoryEntries')
      .mockImplementation((dir, names, change) => {
        const close = vi.fn()
        watches.set(join(dir, names[0] ?? ''), { change, close })
        return { close, ready: Promise.resolve() }
      })
    try {
      const { store, service } = await launch()
      await service.startWatching()
      const realRoot = realpathSync(root)
      const oldWatch = watches.get(join(realRoot, 'gen1', 'settings.json'))
      expect(oldWatch).toBeDefined()
      symlinkSync(gen2, join(root, 'next'))
      renameSync(join(root, 'next'), current)
      const linkWatch = watches.get(join(realRoot, 'current'))
      expect(linkWatch).toBeDefined()
      linkWatch?.change('current')
      await vi.waitFor(() => expect(store.getSettings().terminalFontSize).toBe(22))
      expect(oldWatch?.close).toHaveBeenCalled()
      const newWatch = watches.get(join(realRoot, 'gen2', 'settings.json'))
      expect(newWatch).toBeDefined()
      expect(spy.mock.calls.every(([dir]) => dir !== realpathSync('/'))).toBe(true)
      writeFileSync(join(gen2, 'settings.json'), '{"terminal.fontSize": 24}')
      newWatch?.change('settings.json')
      await vi.waitFor(() => expect(store.getSettings().terminalFontSize).toBe(24))
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps watching a file link reached through a parent symlink and ..', async () => {
    const subdir = join(root, 'gen1', 'subdir')
    const config = join(root, 'gen1', 'config')
    const v1 = join(root, 'v1.json')
    const v2 = join(root, 'v2.json')
    mkdirSync(subdir, { recursive: true })
    mkdirSync(config, { recursive: true })
    writeFileSync(v1, '{"terminal.fontSize": 18}')
    writeFileSync(v2, '{"terminal.fontSize": 25}')
    symlinkSync(v1, join(config, 'settings.json'))
    symlinkSync(subdir, join(root, 'current'))
    symlinkSync(`${join(root, 'current')}/../config`, join(root, 'linked-dir'))
    path = join(root, 'linked-dir', 'settings.json')
    const watches = new Map<string, (name: string | null) => void>()
    const spy = vi
      .spyOn(directoryWatch, 'watchDirectoryEntries')
      .mockImplementation((dir, names, change) => {
        watches.set(join(dir, names[0] ?? ''), change)
        return { close: vi.fn(), ready: Promise.resolve() }
      })
    try {
      const { store, service } = await launch()
      await service.startWatching()
      const fileLinkWatch = watches.get(join(realpathSync(config), 'settings.json'))
      expect(fileLinkWatch).toBeDefined()
      symlinkSync(v2, join(config, 'next.json'))
      renameSync(join(config, 'next.json'), join(config, 'settings.json'))
      fileLinkWatch?.('settings.json')
      await vi.waitFor(() => expect(store.getSettings().terminalFontSize).toBe(25))
    } finally {
      spy.mockRestore()
    }
  })

  it('writes through the link and keeps it and the file mode', async () => {
    const { store, service } = await launch()
    store.updateSettings({ terminalFontSize: 21 })
    await service.flush()

    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(join(dotfiles(), 'orca.json'), 'utf8'))).toEqual({
      'terminal.fontSize': 21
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
})

describe('settings file rollout', () => {
  afterEach(() => vi.unstubAllEnvs())

  async function start(flag: '0' | '1'): Promise<Store> {
    vi.stubEnv('ORCA_SETTINGS_FILE', flag)
    const store = openProfile()
    await startSettingsFile(store, join(root, 'home'))
    return store
  }

  it('keeps changes made while it is switched off when it comes back on', async () => {
    writeFileSync(path, '{"terminal.fontSize": 12, "appearance.theme": "dark"}')
    await closeSettingsFile(await start('1'))
    await saveProfile()

    const off = await start('0')
    off.updateSettings({ terminalFontSize: 15 })
    expect(off.getSettings()).toMatchObject({ terminalFontSize: 15, theme: 'dark' })
    await saveProfile()
    expect(fileValues()).toEqual({ 'terminal.fontSize': 12, 'appearance.theme': 'dark' })

    const on = await start('1')
    expect(on.getSettings()).toMatchObject({ terminalFontSize: 15, theme: 'dark' })
    expect(on.getSettings().settingsFileState?.paused).toBeUndefined()
    expect(fileValues()).toEqual({ 'terminal.fontSize': 15, 'appearance.theme': 'dark' })
    await closeSettingsFile(on)
  })
})
