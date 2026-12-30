import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { persistWindowsAppIcon } from './windows-app-icon'

vi.mock('electron', () => ({ app: { isPackaged: false }, shell: {} }))

const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
const appUserModelId = 'com.stablyai.orca'

let root = ''
let iconDir = ''
let customIconPath = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-win-app-icon-'))
  iconDir = join(root, 'app-icon')
  customIconPath = join(root, 'custom.png')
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

async function createShortcuts(initial: Record<string, Partial<Electron.ShortcutDetails>>) {
  const shortcuts = new Map<string, Electron.ShortcutDetails>()
  for (const [name, details] of Object.entries(initial)) {
    const shortcutPath = join(root, name)
    await writeFile(shortcutPath, linkBytes(details.icon))
    shortcuts.set(shortcutPath, { target: exePath, appUserModelId, iconIndex: 0, ...details })
  }
  const written: string[] = []
  const writtenOptions: Electron.ShortcutDetails[] = []
  let linkReads = 0
  let encodedFrames = 0
  const image = {
    isEmpty: () => false,
    resize: () => ({
      toPNG: () => {
        encodedFrames++
        return Buffer.from('png')
      }
    })
  }
  return {
    written,
    writtenOptions,
    linkReads: () => linkReads,
    encodedFrames: () => encodedFrames,
    icon: (name: string) => shortcuts.get(join(root, name))?.icon,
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
          readShortcutLink: (shortcutPath) => {
            linkReads++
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
  it("only updates this install's shortcuts and restores them on classic", async () => {
    vi.stubEnv('ORCA_TEST_LOCALAPPDATA', 'C:\\Users\\Alice\\AppData\\Local')
    const shortcuts = await createShortcuts({
      'own.lnk': { target: exePath.toLowerCase(), args: '--profile work', icon: '' },
      'env.lnk': { icon: '%ORCA_TEST_LOCALAPPDATA%\\Programs\\orca\\Orca.exe' },
      'other-exe.lnk': { target: 'C:\\Other\\Orca.exe', icon: '' },
      'other-aumi.lnk': { appUserModelId: 'com.stablyai.orca.dev', icon: '' }
    })

    await shortcuts.apply('classic')
    expect(shortcuts.linkReads()).toBe(0)

    await shortcuts.apply('custom')

    expect(shortcuts.writtenOptions[0]).toEqual({
      target: exePath.toLowerCase(),
      icon: shortcuts.icon('own.lnk'),
      iconIndex: 0
    })
    expect(shortcuts.written).toEqual([join(root, 'own.lnk'), join(root, 'env.lnk')])
    expect(shortcuts.icon('own.lnk')).toContain(join(iconDir, 'windows-icon-custom-'))

    await shortcuts.apply('classic')

    expect(shortcuts.written).toHaveLength(4)
    expect(shortcuts.icon('own.lnk')).toBe(exePath)
    expect(shortcuts.icon('env.lnk')).toBe(exePath)
  })

  it("never replaces the user's own shortcut icon", async () => {
    const shortcuts = await createShortcuts({
      'own-file.lnk': { icon: 'D:\\icons\\mine.ico' },
      'other-index.lnk': { icon: exePath, iconIndex: 2 }
    })

    await shortcuts.apply('classic')
    await shortcuts.apply('custom')

    expect(shortcuts.written).toEqual([])
  })

  it('encodes a custom icon again only after the image is replaced', async () => {
    const shortcuts = await createShortcuts({ 'own.lnk': { icon: '' } })

    await shortcuts.apply('custom')
    await shortcuts.apply('custom')
    expect(shortcuts.encodedFrames()).toBe(6)
    expect(shortcuts.linkReads()).toBe(1)
    const firstIcon = shortcuts.icon('own.lnk')

    await utimes(customIconPath, 1_000, 1_000)
    await shortcuts.apply('custom')
    expect(shortcuts.encodedFrames()).toBe(12)
    expect(shortcuts.icon('own.lnk')).not.toBe(firstIcon)
  })

  it('skips writing shortcuts whose icon is already current', async () => {
    const shortcuts = await createShortcuts({
      'empty.lnk': { icon: '' },
      'exe.lnk': { icon: exePath.toLowerCase() }
    })

    await writeFile(join(root, 'empty.lnk'), linkBytes('windows-icon-'))
    await writeFile(join(root, 'exe.lnk'), linkBytes('windows-icon-'))
    await shortcuts.apply('classic')
    expect(shortcuts.linkReads()).toBe(2)
    expect(shortcuts.written).toEqual([])

    await shortcuts.apply('custom')
    expect(shortcuts.written).toHaveLength(2)

    await writeFile(join(root, 'empty.lnk'), linkBytes(''))
    await writeFile(join(root, 'exe.lnk'), linkBytes(''))
    await shortcuts.apply('custom')
    expect(shortcuts.linkReads()).toBe(6)
    expect(shortcuts.written).toHaveLength(2)
  })

  it('restores shortcuts with uppercase managed icon paths on classic', async () => {
    const shortcuts = await createShortcuts({
      'upper.lnk': { icon: join(iconDir, 'WINDOWS-ICON-OLD.ICO') }
    })

    await shortcuts.apply('classic')

    expect(shortcuts.linkReads()).toBe(1)
    expect(shortcuts.written).toEqual([join(root, 'upper.lnk')])
    expect(shortcuts.icon('upper.lnk')).toBe(exePath)
  })
})
