import { writeFileSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WindowsNotifications from '@orca/windows-notifications'
import { persistWindowsAppIcon } from './windows-app-icon'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))
vi.mock('../../../../resources/build/icon.ico?asset', () => ({
  default: 'resources/build/icon.ico'
}))
vi.mock('../../../../resources/app-icons/orca-blue.ico?asset', () => ({
  default: 'resources/app-icons/orca-blue.ico'
}))
vi.mock('../../../../resources/app-icons/orca-watercolor.ico?asset', () => ({
  default: 'resources/app-icons/orca-watercolor.ico'
}))

const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
const appUserModelId = 'com.stablyai.orca'

let root = ''
let iconDir = ''
let customIconPath = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-win-app-icon-'))
  iconDir = join(root, 'app-icon')
  customIconPath = join(root, 'custom.png')
  await mkdir(join(root, 'TaskBar'))
  await writeFile(customIconPath, 'custom')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

// Real links can hold the UTF-16LE icon path at an odd offset.
function linkBytes(icon = ''): Buffer {
  return Buffer.concat([Buffer.alloc(1), Buffer.from(icon, 'utf16le')])
}

async function createShortcuts(
  initial: Record<string, Partial<Electron.ShortcutDetails>>,
  refreshPinnedIcon: typeof WindowsNotifications.refreshPinnedIcon | null = async () => true
) {
  const shortcuts = new Map<string, Electron.ShortcutDetails>()
  for (const [name, details] of Object.entries(initial)) {
    const shortcutPath = join(root, name)
    await writeFile(shortcutPath, linkBytes(details.icon))
    shortcuts.set(shortcutPath, { target: exePath, appUserModelId, iconIndex: 0, ...details })
  }
  const written: string[] = []
  const writtenOptions: Electron.ShortcutDetails[] = []
  const image = {
    isEmpty: () => false,
    resize: () => ({
      toPNG: () => Buffer.from('png')
    })
  }
  return {
    written,
    writtenOptions,
    icon: (name: string) => shortcuts.get(join(root, name))?.icon,
    setIcon: (name: string, icon: string) => {
      const path = join(root, name)
      shortcuts.set(path, { target: exePath, appUserModelId, iconIndex: 0, icon })
      writeFileSync(path, linkBytes(icon))
    },
    apply: (value: string) =>
      persistWindowsAppIcon(value, image, {
        appUserModelId,
        customIconPath,
        exePath,
        iconDir,
        isDevApp: false,
        platform: 'win32',
        shortcutPaths: [...shortcuts.keys()],
        shortcutStore: {
          refreshPinnedIcon: refreshPinnedIcon ?? undefined,
          readShortcutLink: (shortcutPath) => {
            const details = shortcuts.get(shortcutPath)
            if (!details) {
              throw new Error('Shortcut not found')
            }
            return details
          },
          writeShortcutLink: (shortcutPath, _operation, options) => {
            written.push(shortcutPath)
            writtenOptions.push(options)
            // Like the shell's 'update': fields not passed in stay as they are.
            shortcuts.set(shortcutPath, { ...shortcuts.get(shortcutPath), ...options })
            writeFileSync(shortcutPath, linkBytes(options.icon))
            return true
          }
        }
      })
  }
}

describe('persistWindowsAppIcon', () => {
  it.each(['false', 'reject'])(
    'retries Classic after a failed pin refresh (%s)',
    async (failure) => {
      const pin = join('TaskBar', 'Orca.lnk')
      let offline = false
      let delivered: Buffer | undefined
      const shortcuts = await createShortcuts({ [pin]: {} }, async (path, icon, mode) => {
        if (offline) {
          if (failure === 'reject') {
            throw new Error('Shell unavailable')
          }
          return false
        }
        if (
          path === join(root, pin) &&
          (mode === 'previous') === (shortcuts.icon(pin) === exePath)
        ) {
          delivered = await readFile(icon)
        }
        return true
      })
      await shortcuts.apply('blue')
      const blue = await readFile('resources/app-icons/orca-blue.ico')
      expect(delivered?.equals(blue)).toBe(true)
      offline = true
      await shortcuts.apply('classic')
      expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
      expect(delivered?.equals(blue)).toBe(true)
      offline = false
      await shortcuts.apply('classic')
      expect(delivered?.equals(await readFile('resources/build/icon.ico'))).toBe(true)
    }
  )

  it('keeps a stable pin and separate Start icon when the first refresh fails', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    let ready = false
    const shortcuts = await createShortcuts({ [pin]: {}, 'Orca.lnk': {} }, async () => ready)
    await shortcuts.apply('blue')
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    expect(shortcuts.icon('Orca.lnk')).not.toBe(shortcuts.icon(pin))
    const blue = await readFile('resources/app-icons/orca-blue.ico')
    expect((await readFile(shortcuts.icon(pin)!)).equals(blue)).toBe(true)
    ready = true
    await shortcuts.apply('watercolor')
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    const watercolor = await readFile('resources/app-icons/orca-watercolor.ico')
    expect((await readFile(shortcuts.icon(pin)!)).equals(watercolor)).toBe(true)
  })

  it('retains the stable link on a missing bridge and preserves an edit during failed refresh of an existing pin', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const missing = await createShortcuts({ [pin]: {}, 'Orca.lnk': {} }, null)
    await missing.apply('blue')
    expect(missing.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    expect(missing.icon('Orca.lnk')).not.toBe(missing.icon(pin))
    const personal = join(root, 'personal.ico')
    let phase = 0
    const shortcuts = await createShortcuts({ [pin]: {}, 'Orca.lnk': {} }, async () => {
      if (phase === 1) {
        throw new Error('native module unavailable')
      }
      if (phase === 2) {
        shortcuts.setIcon(pin, personal)
        return false
      }
      return true
    })
    await shortcuts.apply('blue')
    phase = 1
    await shortcuts.apply('watercolor')
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    expect(shortcuts.icon('Orca.lnk')).not.toBe(shortcuts.icon(pin))
    phase = 2
    await shortcuts.apply('blue')
    expect(shortcuts.icon(pin)).toBe(personal)
    await shortcuts.apply('classic')
    expect(shortcuts.icon(pin)).toBe(personal)
  })

  it('preserves a personal icon chosen while refreshing an orphaned cached resource', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const old = join(iconDir, 'windows-icon-custom-1200.25-4321.ico')
    const personal = join(root, 'personal.ico')
    const shortcuts = await createShortcuts({ [pin]: {} }, async (path, icon, mode) => {
      if (
        mode === 'previous' &&
        path === join(root, pin) &&
        icon === join(iconDir, 'windows-icon-taskbar.ico')
      ) {
        shortcuts.setIcon(pin, personal)
      }
      return true
    })
    await shortcuts.apply('blue')
    shortcuts.setIcon(pin, old)
    await shortcuts.apply('classic')
    expect(shortcuts.icon(pin)).toBe(personal)
  })

  it('restores the cached pin after an installer resets the link without touching an old icon', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const shortcuts = await createShortcuts({ [pin]: {}, 'Orca.lnk': {} })
    await shortcuts.apply('blue')
    const stable = shortcuts.icon(pin)!
    const old = join(iconDir, 'windows-icon-d27a7b571dfa4078.ico')
    await writeFile(old, await readFile('resources/app-icons/orca-blue.ico'))
    const classic = await readFile('resources/build/icon.ico')
    shortcuts.setIcon(pin, exePath)
    await shortcuts.apply('classic')
    expect((await readFile(stable)).equals(classic)).toBe(true)
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))

    await shortcuts.apply('watercolor')
    shortcuts.setIcon(pin, old)
    await shortcuts.apply('classic')
    expect((await readFile(stable)).equals(classic)).toBe(true)
    const blue = await readFile('resources/app-icons/orca-blue.ico')
    expect((await readFile(old)).equals(blue)).toBe(true)
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    expect(shortcuts.icon('Orca.lnk')).not.toBe(stable)
  })

  it('recovers Classic after an installer resets both links while Explorer still uses a Start icon', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const start = 'Orca.lnk'
    const inherited = join(iconDir, 'windows-icon-start-92a53887-37ff-40b5-9be8-7f3d26746c79.ico')
    const blue = await readFile('resources/app-icons/orca-blue.ico')
    await mkdir(iconDir)
    await writeFile(inherited, blue)
    let bound = inherited
    const shortcuts = await createShortcuts(
      { [pin]: { icon: exePath }, [start]: {} },
      async (path, icon, mode) => {
        if (path === join(root, pin) && mode === 'reloadPin') {
          bound = icon
        }
        return true
      }
    )
    await writeFile(join(iconDir, 'windows-icon-start-personal.ico.pinned'), '')
    await shortcuts.apply('classic')
    expect(shortcuts.icon(pin)).toBe(exePath)
    expect(shortcuts.icon(start)).toBeUndefined()

    // The marker survives a failed replacement even if neither reset link names the old ICO.
    await writeFile(`${inherited}.pinned`, '')
    shortcuts.setIcon(pin, customIconPath)
    await shortcuts.apply('classic')
    expect(shortcuts.icon(pin)).toBe(customIconPath)
    expect(shortcuts.icon(start)).toBeUndefined()

    shortcuts.setIcon(pin, exePath)
    await shortcuts.apply('classic')
    expect(bound).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    expect(shortcuts.icon(pin)).toBe(bound)
    expect((await readFile(bound)).equals(await readFile('resources/build/icon.ico'))).toBe(true)
    expect((await readFile(inherited)).equals(blue)).toBe(true)
  })

  it('migrates mismatched old links once and ignores a matching filename in the arguments', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const old = join(iconDir, 'windows-icon-custom-1200.25-4321.ico')
    const shortcuts = await createShortcuts({
      [pin]: { icon: old },
      'Orca.lnk': { icon: exePath, args: 'windows-icon-d27a7b571dfa4078.ico' }
    })
    await mkdir(iconDir)
    await writeFile(old, 'old custom')
    await writeFile(join(root, 'Orca.lnk'), linkBytes('windows-icon-d27a7b571dfa4078.ico'))
    await shortcuts.apply('blue')
    await shortcuts.apply('blue')
    expect(shortcuts.written).toHaveLength(2)
    expect(shortcuts.icon(pin)).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    const blue = await readFile('resources/app-icons/orca-blue.ico')
    expect((await readFile(shortcuts.icon('Orca.lnk')!)).equals(blue)).toBe(true)
    expect(await readFile(old, 'utf8')).toBe('old custom')
  })

  it('recovers a stale pin binding after a failed path migration without rebinding Start', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const old = join(iconDir, 'windows-icon-d27a7b571dfa4078.ico')
    await mkdir(iconDir)
    await writeFile(old, 'immutable')
    const bindings = new Map([
      [join(root, pin), old],
      [join(root, 'Orca.lnk'), old]
    ])
    let available = false
    const shortcuts = await createShortcuts(
      { [pin]: { icon: old }, 'Orca.lnk': { icon: old } },
      async (path, icon, mode) => {
        if (available && mode === 'reloadPin') {
          bindings.set(path, icon)
        }
        return available
      }
    )
    await shortcuts.apply('blue')
    expect(await readFile(bindings.get(join(root, pin))!, 'utf8')).toBe('immutable')
    available = true
    await shortcuts.apply('watercolor')
    const bound = bindings.get(join(root, pin))!
    expect(bound).toBe(join(iconDir, 'windows-icon-taskbar.ico'))
    const watercolor = await readFile('resources/app-icons/orca-watercolor.ico')
    expect((await readFile(bound)).equals(watercolor)).toBe(true)
    expect(bindings.get(join(root, 'Orca.lnk'))).toBe(old)
    expect(await readFile(old, 'utf8')).toBe('immutable')
  })

  it('does not replace a shared file at the taskbar resource path', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const stable = join(iconDir, 'windows-icon-taskbar.ico')
    await mkdir(iconDir)
    await link(customIconPath, stable)
    const shortcuts = await createShortcuts({ [pin]: { icon: exePath } })
    await shortcuts.apply('blue')
    expect(shortcuts.icon(pin)).toBe(exePath)
    expect(await readFile(stable, 'utf8')).toBe('custom')
  })

  it('keeps a copied pin stable while switching Start to a separate resource, including after re-pinning', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const start = 'Orca.lnk'
    const shortcuts = await createShortcuts({ [start]: {} })
    await shortcuts.apply('blue')
    const first = shortcuts.icon(start)!
    expect(
      (await readFile(first)).equals(await readFile('resources/app-icons/orca-blue.ico'))
    ).toBe(true)
    shortcuts.setIcon(pin, first)
    await shortcuts.apply('watercolor')
    const next = shortcuts.icon(start)!
    expect(next).not.toBe(first)
    expect(shortcuts.icon(pin)).toBe(first)
    const watercolor = await readFile('resources/app-icons/orca-watercolor.ico')
    expect((await readFile(first)).equals(watercolor)).toBe(true)
    expect((await readFile(next)).equals(watercolor)).toBe(true)
    await shortcuts.apply('watercolor')
    expect(shortcuts.icon(start)).toBe(next)

    shortcuts.setIcon(pin, next)
    // The old pin now contains Watercolor but its cached large icon may still be Blue.
    await shortcuts.apply('watercolor')
    expect(shortcuts.icon(start)).not.toBe(first)
    expect(shortcuts.icon(start)).not.toBe(next)
    expect((await readFile(shortcuts.icon(start)!)).equals(watercolor)).toBe(true)
    await shortcuts.apply('custom')
    expect(shortcuts.icon(pin)).toBe(next)
    expect(shortcuts.icon(start)).not.toBe(next)
    expect((await readFile(next)).readUInt16LE(4)).toBe(6)
    expect((await readFile(first)).equals(watercolor)).toBe(true)
    await rm(customIconPath)
    await shortcuts.apply('custom')
    const classic = await readFile('resources/build/icon.ico')
    expect((await readFile(next)).equals(classic)).toBe(true)
    expect((await readFile(shortcuts.icon(start)!)).equals(classic)).toBe(true)
    await rm(next)
    await shortcuts.apply('classic')
    expect((await readFile(next)).equals(classic)).toBe(true)
  })

  it('preserves a personal icon selected while the pin is being restored', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const personal = join(iconDir, 'mine.ico')
    let restoring = false
    const shortcuts = await createShortcuts({ [pin]: {} }, async () => {
      if (restoring) {
        shortcuts.setIcon(pin, personal)
      }
      return true
    })
    await shortcuts.apply('custom')
    restoring = true
    await shortcuts.apply('classic')
    expect(shortcuts.icon(pin)).toBe(personal)
  })

  it('preserves the original links on a failed resource write and heals when the path is available', async () => {
    const pin = join('TaskBar', 'Orca.lnk')
    const stable = join(iconDir, 'windows-icon-taskbar.ico')
    const shortcuts = await createShortcuts({ 'Orca.lnk': {}, [pin]: { icon: exePath } })
    await mkdir(stable, { recursive: true })
    await shortcuts.apply('watercolor')
    expect(shortcuts.written).toEqual([])
    await rm(stable, { recursive: true })
    await shortcuts.apply('watercolor')
    expect(shortcuts.icon(pin)).toBe(stable)
    expect(shortcuts.icon('Orca.lnk')).not.toBe(stable)
    expect(
      (await readFile(stable)).equals(await readFile('resources/app-icons/orca-watercolor.ico'))
    ).toBe(true)
  })

  it("only updates this install's shortcuts and restores them on classic", async () => {
    vi.stubEnv('ORCA_TEST_LOCALAPPDATA', 'C:\\Users\\Alice\\AppData\\Local')
    const shortcuts = await createShortcuts({
      'own.lnk': { target: exePath.toLowerCase(), args: '--profile work', icon: '' },
      'env.lnk': { icon: '%ORCA_TEST_LOCALAPPDATA%\\Programs\\orca\\Orca.exe' },
      'other-exe.lnk': { target: 'C:\\Other\\Orca.exe', icon: '' },
      'other-aumi.lnk': { appUserModelId: 'com.stablyai.orca.dev', icon: '' }
    })

    await shortcuts.apply('classic')

    await shortcuts.apply('custom')

    expect(shortcuts.writtenOptions[0]).toEqual({
      target: exePath.toLowerCase(),
      icon: shortcuts.icon('own.lnk'),
      iconIndex: 0
    })
    expect(shortcuts.written).toEqual([join(root, 'own.lnk'), join(root, 'env.lnk')])
    const custom = shortcuts.icon('own.lnk')!
    expect((await readFile(custom)).readUInt16LE(4)).toBe(6)
    await shortcuts.apply('classic')
    const classic = shortcuts.icon('own.lnk')!
    expect(classic).not.toBe(custom)
    expect(shortcuts.icon('env.lnk')).toBe(classic)
    expect((await readFile(classic)).equals(await readFile('resources/build/icon.ico'))).toBe(true)
  })

  it("never replaces the user's own shortcut icon", async () => {
    const shortcuts = await createShortcuts({
      'own-file.lnk': { icon: 'D:\\icons\\mine.ico' },
      [join('TaskBar', 'Orca.lnk')]: { icon: join(iconDir, 'windows-icon-personal.ico') },
      'other-index.lnk': { icon: exePath, iconIndex: 2 }
    })

    await shortcuts.apply('classic')
    await shortcuts.apply('custom')

    expect(shortcuts.written).toEqual([])
  })

  it('replaces a damaged Start resource without overwriting its bytes', async () => {
    const shortcuts = await createShortcuts({ 'own.lnk': { icon: '' } })
    await shortcuts.apply('custom')
    const stable = shortcuts.icon('own.lnk')!
    await writeFile(stable, 'damaged')
    await utimes(customIconPath, 1_000, 1_000)
    await shortcuts.apply('custom')
    expect(shortcuts.icon('own.lnk')).not.toBe(stable)
    expect(await readFile(stable, 'utf8')).toBe('damaged')
    expect((await readFile(shortcuts.icon('own.lnk')!)).readUInt16LE(4)).toBe(6)
  })

  it('skips writing shortcuts whose icon is already current', async () => {
    const shortcuts = await createShortcuts({
      'empty.lnk': { icon: '' },
      'exe.lnk': { icon: exePath.toLowerCase() }
    })

    await writeFile(join(root, 'empty.lnk'), linkBytes('windows-icon-'))
    await writeFile(join(root, 'exe.lnk'), linkBytes('windows-icon-'))
    await shortcuts.apply('classic')
    expect(shortcuts.written).toEqual([])

    await shortcuts.apply('custom')
    expect(shortcuts.written).toHaveLength(2)

    await writeFile(join(root, 'empty.lnk'), linkBytes(''))
    await writeFile(join(root, 'exe.lnk'), linkBytes(''))
    await shortcuts.apply('custom')
    expect(shortcuts.written).toHaveLength(2)
  })

  it('restores shortcuts with uppercase managed icon paths on classic', async () => {
    const shortcuts = await createShortcuts({
      'upper.lnk': { icon: join(iconDir, 'WINDOWS-ICON-1234567890ABCDEF.ICO') }
    })

    await shortcuts.apply('classic')

    expect(shortcuts.written).toEqual([join(root, 'upper.lnk')])
    expect(
      (await readFile(shortcuts.icon('upper.lnk')!)).equals(
        await readFile('resources/build/icon.ico')
      )
    ).toBe(true)
  })
})
