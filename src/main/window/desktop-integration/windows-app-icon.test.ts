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

function pngHeader(side: number): Buffer {
  const png = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12, 'ascii')
  png.writeUInt32BE(side, 16)
  png.writeUInt32BE(side, 20)
  return png
}

async function createShortcuts(initial: Record<string, Partial<Electron.ShortcutDetails>>) {
  const shortcuts = new Map<string, Electron.ShortcutDetails>()
  for (const [name, details] of Object.entries(initial)) {
    const shortcutPath = join(root, name)
    await writeFile(shortcutPath, 'lnk')
    shortcuts.set(shortcutPath, { target: exePath, appUserModelId, iconIndex: 0, ...details })
  }
  const written: string[] = []
  let encodedFrames = 0
  const image = {
    isEmpty: () => false,
    resize: ({ width }: { width: number }) => ({
      toPNG: () => {
        encodedFrames++
        return pngHeader(width)
      }
    })
  }
  return {
    written,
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
            const details = shortcuts.get(shortcutPath)
            if (!details) {
              throw new Error('Shortcut not found')
            }
            return details
          },
          writeShortcutLink: (shortcutPath, _operation, options) => {
            written.push(shortcutPath)
            shortcuts.set(shortcutPath, options)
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
      'own.lnk': { target: exePath.toLowerCase(), icon: '' },
      'env.lnk': { icon: '%ORCA_TEST_LOCALAPPDATA%\\Programs\\orca\\Orca.exe' },
      'other-exe.lnk': { target: 'C:\\Other\\Orca.exe', icon: '' },
      'other-aumi.lnk': { appUserModelId: 'com.stablyai.orca.dev', icon: '' }
    })

    await shortcuts.apply('custom')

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
    const firstIcon = shortcuts.icon('own.lnk')

    await utimes(customIconPath, 1_000, 1_000)
    await shortcuts.apply('custom')
    expect(shortcuts.encodedFrames()).toBe(12)
    expect(shortcuts.icon('own.lnk')).not.toBe(firstIcon)
  })
})
