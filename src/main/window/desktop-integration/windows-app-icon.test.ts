import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  encodePngsToIco,
  persistWindowsAppIcon,
  resolveWindowsAppShortcutPaths,
  type WindowsShortcutStore
} from './windows-app-icon'

vi.mock('electron', () => ({
  app: {
    getPath: () => '',
    isPackaged: false
  },
  shell: {
    readShortcutLink: () => {
      throw new Error('Unexpected default shell.readShortcutLink call')
    },
    writeShortcutLink: () => false
  }
}))

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Builds a minimal valid PNG header+payload with distinct marker bytes for ICO framing checks. */
function makeSyntheticPng(width: number, height: number, marker: number): Buffer {
  const payload = Buffer.alloc(37)
  for (let index = 0; index < PNG_SIGNATURE.length; index++) {
    payload[index] = PNG_SIGNATURE[index]
  }
  payload.writeUInt32BE(13, 8)
  payload.write('IHDR', 12, 'ascii')
  payload.writeUInt32BE(width, 16)
  payload.writeUInt32BE(height, 20)
  payload[24] = 8
  payload[25] = 6
  payload[26] = 0
  payload[27] = 0
  payload[28] = 0
  payload.writeUInt32BE(marker, 29)
  payload.write('IEND', 33, 'ascii')
  return payload
}

function createFakeImage(marker: number) {
  return {
    isEmpty: () => false,
    resize: ({ width, height }: { width: number; height: number; quality: 'best' }) => ({
      toPNG: () => makeSyntheticPng(width, height, marker + width)
    })
  }
}

type ShortcutWriteRecord = {
  operation: 'create' | 'update' | 'replace'
  options: Electron.ShortcutDetails
  shortcutPath: string
}

function createShortcutHarness(
  initial: Record<string, Electron.ShortcutDetails>,
  overrides: {
    failReadPaths?: ReadonlySet<string>
    failWriteFalsePaths?: ReadonlySet<string>
    failWriteThrowPaths?: ReadonlySet<string>
  } = {}
): {
  readPaths: string[]
  shortcuts: Map<string, Electron.ShortcutDetails>
  store: WindowsShortcutStore
  writes: ShortcutWriteRecord[]
} {
  const shortcuts = new Map(Object.entries(initial))
  const readPaths: string[] = []
  const writes: ShortcutWriteRecord[] = []

  const store: WindowsShortcutStore = {
    readShortcutLink: (shortcutPath) => {
      readPaths.push(shortcutPath)
      if (overrides.failReadPaths?.has(shortcutPath)) {
        throw new Error('EACCES: cannot read shortcut')
      }
      const details = shortcuts.get(shortcutPath)
      if (!details) {
        throw new Error('Shortcut not found')
      }
      return { ...details }
    },
    writeShortcutLink: (shortcutPath, operation, options) => {
      writes.push({ shortcutPath, operation, options: { ...options } })
      if (overrides.failWriteThrowPaths?.has(shortcutPath)) {
        throw new Error('EACCES: read-only shortcut')
      }
      if (overrides.failWriteFalsePaths?.has(shortcutPath)) {
        return false
      }
      shortcuts.set(shortcutPath, { ...options })
      return true
    }
  }

  return { readPaths, shortcuts, store, writes }
}

const tempDirs: string[] = []

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-win-app-icon-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('encodePngsToIco', () => {
  it('writes valid ICO header, directory entries and exact PNG payloads', () => {
    const png256 = makeSyntheticPng(256, 256, 0x11223344)
    const png48 = makeSyntheticPng(48, 48, 0x55667788)
    const png16 = makeSyntheticPng(16, 16, 0x99aabbcc)

    const ico = encodePngsToIco([png256, png48, png16])

    // ICONDIR: reserved=0, type=1 (ICO), count=3
    expect(ico.readUInt16LE(0)).toBe(0)
    expect(ico.readUInt16LE(2)).toBe(1)
    expect(ico.readUInt16LE(4)).toBe(3)

    // 6-byte header + 3 * 16-byte directory = 54 bytes before payload
    expect(ico.byteLength).toBe(54 + 37 + 37 + 37)

    // Entry 0: 256x256 encodes width/height as 0 in ICONDIRENTRY
    expect(ico[6]).toBe(0)
    expect(ico[7]).toBe(0)
    expect(ico[8]).toBe(0)
    expect(ico[9]).toBe(0)
    expect(ico.readUInt16LE(10)).toBe(1)
    expect(ico.readUInt16LE(12)).toBe(32)
    expect(ico.readUInt32LE(14)).toBe(37)
    expect(ico.readUInt32LE(18)).toBe(54)

    // Entry 1: 48x48
    expect(ico[22]).toBe(48)
    expect(ico[23]).toBe(48)
    expect(ico.readUInt16LE(26)).toBe(1)
    expect(ico.readUInt16LE(28)).toBe(32)
    expect(ico.readUInt32LE(30)).toBe(37)
    expect(ico.readUInt32LE(34)).toBe(91)

    // Entry 2: 16x16
    expect(ico[38]).toBe(16)
    expect(ico[39]).toBe(16)
    expect(ico.readUInt32LE(46)).toBe(37)
    expect(ico.readUInt32LE(50)).toBe(128)

    const slice0 = ico.subarray(54, 91)
    const slice1 = ico.subarray(91, 128)
    const slice2 = ico.subarray(128, 165)
    expect(slice0.length).toBe(png256.length)
    expect(slice0.equals(png256)).toBe(true)
    expect(slice1.length).toBe(png48.length)
    expect(slice1.equals(png48)).toBe(true)
    expect(slice2.length).toBe(png16.length)
    expect(slice2.equals(png16)).toBe(true)
  })

  it('rejects empty frame lists, non-PNG bytes and dimensions over 256px', () => {
    expect(() => encodePngsToIco([])).toThrow('1..65535')
    expect(() => encodePngsToIco([Buffer.from('not-a-png-payload-at-all-123456')])).toThrow(
      'PNG signature'
    )
    expect(() => encodePngsToIco([makeSyntheticPng(512, 512, 1)])).toThrow('512x512')
  })
})

describe('resolveWindowsAppShortcutPaths', () => {
  it('resolves Start Menu, pinned Taskbar and Desktop links and deduplicates', () => {
    const appData = 'C:\\Users\\Alice\\AppData\\Roaming'
    const paths = resolveWindowsAppShortcutPaths({
      appDataDir: appData,
      programDataDir: 'C:\\ProgramData',
      desktopDir: 'C:\\Users\\Alice\\Desktop',
      publicDir: 'C:\\Users\\Public'
    })

    const pinnedRel = 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar\\Orca.lnk'
    expect(paths).toEqual([
      `${appData}\\Microsoft\\Windows\\Start Menu\\Programs\\Orca.lnk`,
      `${appData}\\${pinnedRel}`,
      'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Orca.lnk',
      'C:\\Users\\Alice\\Desktop\\Orca.lnk',
      'C:\\Users\\Public\\Desktop\\Orca.lnk'
    ])

    const deduped = resolveWindowsAppShortcutPaths({
      appDataDir: appData,
      programDataDir: 'c:/users/alice/appdata/roaming/',
      desktopDir: '',
      publicDir: ''
    })
    expect(deduped).toEqual([
      `${appData}\\Microsoft\\Windows\\Start Menu\\Programs\\Orca.lnk`,
      `${appData}\\${pinnedRel}`
    ])
  })
})

describe('persistWindowsAppIcon', () => {
  it('persists hashed .ico, filters shortcuts, rotates cache and restores classic', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const startMenuLink = join(root, 'StartMenu-Orca.lnk')
    const otherExeLink = join(root, 'OtherExe-Orca.lnk')
    const otherAumiLink = join(root, 'OtherAumi-Orca.lnk')
    const missingAumiLink = join(root, 'NoAumi-Orca.lnk')
    const nonexistentLink = join(root, 'Missing-Orca.lnk')

    await Promise.all([
      writeFile(startMenuLink, 'lnk'),
      writeFile(otherExeLink, 'lnk'),
      writeFile(otherAumiLink, 'lnk'),
      writeFile(missingAumiLink, 'lnk')
    ])

    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
    const appUserModelId = 'com.stablyai.orca'
    const harness = createShortcutHarness({
      [startMenuLink]: {
        target: 'c:/users/alice/appdata/local/programs/orca/orca.exe',
        cwd: 'C:\\Users\\Alice\\Projects',
        args: '--profile=work',
        description: 'Orca Workspace',
        icon: '',
        iconIndex: 0,
        appUserModelId: 'COM.STABLYAI.ORCA',
        toastActivatorClsid: '{12345678-1234-1234-1234-1234567890AB}'
      },
      [otherExeLink]: {
        target: 'C:\\Program Files\\OtherApp\\OtherApp.exe',
        icon: 'C:\\Program Files\\OtherApp\\OtherApp.exe',
        iconIndex: 0,
        appUserModelId
      },
      [otherAumiLink]: {
        target: exePath,
        icon: exePath,
        iconIndex: 0,
        appUserModelId: 'com.stablyai.orca.dev.deadbeef01'
      },
      [missingAumiLink]: {
        target: exePath,
        icon: exePath,
        iconIndex: 0,
        appUserModelId: ''
      }
    })
    const shortcutPaths = [
      startMenuLink,
      otherExeLink,
      otherAumiLink,
      missingAumiLink,
      nonexistentLink
    ]

    // Classic on an already-default shortcut (empty icon, index 0) performs no write
    await persistWindowsAppIcon('classic', createFakeImage(1), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })
    expect(harness.writes).toHaveLength(0)

    // Apply watercolor icon
    await persistWindowsAppIcon('watercolor', createFakeImage(100), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })

    expect(harness.writes).toHaveLength(1)
    expect(harness.writes[0].shortcutPath).toBe(startMenuLink)
    expect(harness.writes[0].operation).toBe('update')
    expect(harness.writes[0].options.cwd).toBe('C:\\Users\\Alice\\Projects')
    expect(harness.writes[0].options.args).toBe('--profile=work')
    expect(harness.writes[0].options.description).toBe('Orca Workspace')
    expect(harness.writes[0].options.appUserModelId).toBe('COM.STABLYAI.ORCA')
    expect(harness.writes[0].options.toastActivatorClsid).toBe(
      '{12345678-1234-1234-1234-1234567890AB}'
    )
    expect(harness.writes[0].options.iconIndex).toBe(0)

    const watercolorIcoPath = harness.writes[0].options.icon ?? ''
    expect(watercolorIcoPath.startsWith(join(iconDir, 'windows-icon-'))).toBe(true)
    expect(watercolorIcoPath.endsWith('.ico')).toBe(true)

    const writtenIco = await readFile(watercolorIcoPath)
    expect(writtenIco.readUInt16LE(0)).toBe(0)
    expect(writtenIco.readUInt16LE(2)).toBe(1)
    expect(writtenIco.readUInt16LE(4)).toBe(6)

    expect(harness.shortcuts.get(otherExeLink)?.icon).toBe(
      'C:\\Program Files\\OtherApp\\OtherApp.exe'
    )
    expect(harness.shortcuts.get(otherAumiLink)?.icon).toBe(exePath)
    expect(harness.shortcuts.get(missingAumiLink)?.icon).toBe(exePath)
    expect(harness.readPaths.includes(nonexistentLink)).toBe(false)

    // Re-applying identical icon skips rewriting the shortcut
    await persistWindowsAppIcon('watercolor', createFakeImage(100), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })
    expect(harness.writes).toHaveLength(1)

    // Switching to blue rotates filename to bust Explorer's cache and cleans the old .ico
    await persistWindowsAppIcon('blue', createFakeImage(200), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })
    expect(harness.writes).toHaveLength(2)
    const blueIcoPath = harness.writes[1].options.icon ?? ''
    expect(blueIcoPath).not.toBe(watercolorIcoPath)
    const filesAfterBlue = await readdir(iconDir)
    expect(filesAfterBlue).toHaveLength(1)
    expect(join(iconDir, filesAfterBlue[0])).toBe(blueIcoPath)

    // Applying custom icon when custom.png exists writes a new .ico and keeps custom.png
    const customPngPath = join(iconDir, 'custom.png')
    await writeFile(customPngPath, makeSyntheticPng(64, 64, 9))
    await persistWindowsAppIcon('custom', createFakeImage(250), {
      appUserModelId,
      customIconPath: customPngPath,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })
    expect(harness.writes).toHaveLength(3)
    const customIcoPath = harness.writes[2].options.icon ?? ''
    expect(customIcoPath).not.toBe(blueIcoPath)

    // Switching back to classic restores exe iconIndex 0 and keeps custom.png intact
    await persistWindowsAppIcon('classic', createFakeImage(1), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })
    expect(harness.writes).toHaveLength(4)
    expect(harness.writes[3].options.icon).toBe(exePath)
    expect(harness.writes[3].options.iconIndex).toBe(0)
    expect(harness.writes[3].options.args).toBe('--profile=work')
    expect(await readdir(iconDir)).toEqual(['custom.png'])
  })

  it('skips non-win32 platforms and unpackaged dev builds', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const shortcutPath = join(root, 'Orca.lnk')
    await writeFile(shortcutPath, 'lnk')
    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
    const harness = createShortcutHarness({
      [shortcutPath]: {
        target: exePath,
        icon: exePath,
        iconIndex: 0,
        appUserModelId: 'com.stablyai.orca'
      }
    })

    await persistWindowsAppIcon('watercolor', createFakeImage(10), {
      appUserModelId: 'com.stablyai.orca',
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'darwin',
      shortcutPaths: [shortcutPath],
      shortcutStore: harness.store
    })
    await persistWindowsAppIcon('watercolor', createFakeImage(10), {
      appUserModelId: 'com.stablyai.orca',
      exePath,
      iconDir,
      isDevApp: true,
      platform: 'win32',
      shortcutPaths: [shortcutPath],
      shortcutStore: harness.store
    })

    expect(harness.readPaths).toHaveLength(0)
    expect(harness.writes).toHaveLength(0)
    await expect(readdir(iconDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('falls back to classic when custom icon is missing and drops empty CLSID', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const shortcutPath = join(root, 'Orca.lnk')
    await writeFile(shortcutPath, 'lnk')
    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
    const harness = createShortcutHarness({
      [shortcutPath]: {
        target: exePath,
        icon: join(iconDir, 'windows-icon-stale.ico'),
        iconIndex: 0,
        appUserModelId: 'com.stablyai.orca',
        toastActivatorClsid: ''
      }
    })

    await persistWindowsAppIcon('custom', createFakeImage(50), {
      appUserModelId: 'com.stablyai.orca',
      customIconPath: join(iconDir, 'missing-custom.png'),
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths: [shortcutPath],
      shortcutStore: harness.store
    })

    expect(harness.writes).toHaveLength(1)
    expect(harness.writes[0].options.icon).toBe(exePath)
    expect(harness.writes[0].options.iconIndex).toBe(0)
    expect('toastActivatorClsid' in harness.writes[0].options).toBe(false)
  })

  it('degrades silently on write failures and retains still-referenced icons', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const readOnlyLink = join(root, 'ProgramData-Orca.lnk')
    const rejectedLink = join(root, 'Rejected-Orca.lnk')
    const writableLink = join(root, 'TaskBar-Orca.lnk')
    await Promise.all([
      writeFile(readOnlyLink, 'lnk'),
      writeFile(rejectedLink, 'lnk'),
      writeFile(writableLink, 'lnk')
    ])

    const exePath = 'C:\\Program Files\\Orca\\Orca.exe'
    const appUserModelId = 'com.stablyai.orca'
    const existingThrowIco = join(iconDir, 'windows-icon-oldthrow0000000.ico')
    const existingFalseIco = join(iconDir, 'windows-icon-oldfalse0000000.ico')
    await persistWindowsAppIcon('watercolor', createFakeImage(1), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths: [],
      shortcutStore: createShortcutHarness({}).store
    })
    await Promise.all([
      writeFile(existingThrowIco, 'old-throw-ico'),
      writeFile(existingFalseIco, 'old-false-ico')
    ])

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = createShortcutHarness(
        {
          [readOnlyLink]: {
            target: exePath,
            icon: existingThrowIco,
            iconIndex: 0,
            appUserModelId
          },
          [rejectedLink]: {
            target: exePath,
            icon: existingFalseIco,
            iconIndex: 0,
            appUserModelId
          },
          [writableLink]: { target: exePath, icon: exePath, iconIndex: 0, appUserModelId }
        },
        {
          failWriteThrowPaths: new Set([readOnlyLink]),
          failWriteFalsePaths: new Set([rejectedLink])
        }
      )

      await persistWindowsAppIcon('blue', createFakeImage(300), {
        appUserModelId,
        exePath,
        iconDir,
        isDevApp: false,
        platform: 'win32',
        shortcutPaths: [readOnlyLink, rejectedLink, writableLink],
        shortcutStore: harness.store
      })

      const updatedWritable = harness.shortcuts.get(writableLink)?.icon ?? ''
      expect(updatedWritable.startsWith(join(iconDir, 'windows-icon-'))).toBe(true)
      expect(updatedWritable).not.toBe(existingThrowIco)
      expect(updatedWritable).not.toBe(existingFalseIco)

      const remaining = await readdir(iconDir)
      expect(remaining.includes('windows-icon-oldthrow0000000.ico')).toBe(true)
      expect(remaining.includes('windows-icon-oldfalse0000000.ico')).toBe(true)
      expect(remaining.length).toBe(3)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('skips stale icon cleanup when reading a candidate shortcut fails', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const unreadableLink = join(root, 'Unreadable.lnk')
    const writableLink = join(root, 'TaskBar-Orca.lnk')
    await mkdir(iconDir, { recursive: true })
    const existingIcoName = 'windows-icon-existing00000000.ico'
    const existingIcoPath = join(iconDir, existingIcoName)
    await Promise.all([
      writeFile(unreadableLink, 'lnk'),
      writeFile(writableLink, 'lnk'),
      writeFile(existingIcoPath, 'existing-ico')
    ])

    const exePath = 'C:\\Program Files\\Orca\\Orca.exe'
    const appUserModelId = 'com.stablyai.orca'
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = createShortcutHarness(
        {
          [unreadableLink]: {
            target: exePath,
            icon: existingIcoPath,
            iconIndex: 0,
            appUserModelId
          },
          [writableLink]: {
            target: exePath,
            icon: existingIcoPath,
            iconIndex: 0,
            appUserModelId
          }
        },
        { failReadPaths: new Set([unreadableLink]) }
      )

      await persistWindowsAppIcon('blue', createFakeImage(310), {
        appUserModelId,
        exePath,
        iconDir,
        isDevApp: false,
        platform: 'win32',
        shortcutPaths: [unreadableLink, writableLink],
        shortcutStore: harness.store
      })

      const blueIcoPath = harness.shortcuts.get(writableLink)?.icon ?? ''
      expect(blueIcoPath.startsWith(join(iconDir, 'windows-icon-'))).toBe(true)
      expect(blueIcoPath).not.toBe(existingIcoPath)

      const remainingAfterBlue = await readdir(iconDir)
      expect(remainingAfterBlue).toContain(existingIcoName)
      expect(remainingAfterBlue).toContain(basename(blueIcoPath))
      expect(remainingAfterBlue).toHaveLength(2)

      await persistWindowsAppIcon('classic', createFakeImage(1), {
        appUserModelId,
        exePath,
        iconDir,
        isDevApp: false,
        platform: 'win32',
        shortcutPaths: [unreadableLink, writableLink],
        shortcutStore: harness.store
      })

      expect(harness.shortcuts.get(writableLink)?.icon).toBe(exePath)
      expect(harness.shortcuts.get(writableLink)?.iconIndex).toBe(0)
      const remainingAfterClassic = await readdir(iconDir)
      expect(remainingAfterClassic).toContain(existingIcoName)
      expect(remainingAfterClassic).toContain(basename(blueIcoPath))
      expect(remainingAfterClassic).toHaveLength(2)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('retains managed icons for filtered shortcuts while cleaning stale ones', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const otherExeLink = join(root, 'OtherExe-Orca.lnk')
    const otherAumiLink = join(root, 'OtherAumi-Orca.lnk')
    const matchingLink = join(root, 'StartMenu-Orca.lnk')
    await mkdir(iconDir, { recursive: true })

    const otherExeIcoName = 'windows-icon-otherexe00000000.ico'
    const otherAumiIcoName = 'windows-icon-otheraumi0000000.ico'
    const replacedIcoName = 'windows-icon-replaced00000000.ico'
    const orphanIcoName = 'windows-icon-orphan0000000000.ico'
    const otherExeIcoPath = join(iconDir, otherExeIcoName)
    const otherAumiIcoPath = join(iconDir, otherAumiIcoName)
    const replacedIcoPath = join(iconDir, replacedIcoName)
    const orphanIcoPath = join(iconDir, orphanIcoName)

    await Promise.all([
      writeFile(otherExeLink, 'lnk'),
      writeFile(otherAumiLink, 'lnk'),
      writeFile(matchingLink, 'lnk'),
      writeFile(otherExeIcoPath, 'other-exe-ico'),
      writeFile(otherAumiIcoPath, 'other-aumi-ico'),
      writeFile(replacedIcoPath, 'replaced-ico'),
      writeFile(orphanIcoPath, 'orphan-ico')
    ])

    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
    const appUserModelId = 'com.stablyai.orca'
    const harness = createShortcutHarness({
      [otherExeLink]: {
        target: 'C:\\Program Files\\OtherOrca\\Orca.exe',
        icon: otherExeIcoPath,
        iconIndex: 0,
        appUserModelId
      },
      [otherAumiLink]: {
        target: exePath,
        icon: otherAumiIcoPath,
        iconIndex: 0,
        appUserModelId: 'com.stablyai.orca.dev.deadbeef01'
      },
      [matchingLink]: {
        target: exePath,
        icon: replacedIcoPath,
        iconIndex: 0,
        appUserModelId
      }
    })
    const shortcutPaths = [otherExeLink, otherAumiLink, matchingLink]

    await persistWindowsAppIcon('blue', createFakeImage(320), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })

    expect(harness.writes).toHaveLength(1)
    expect(harness.writes[0].shortcutPath).toBe(matchingLink)
    expect(harness.shortcuts.get(otherExeLink)?.icon).toBe(otherExeIcoPath)
    expect(harness.shortcuts.get(otherAumiLink)?.icon).toBe(otherAumiIcoPath)

    const blueIcoPath = harness.shortcuts.get(matchingLink)?.icon ?? ''
    expect(blueIcoPath.startsWith(join(iconDir, 'windows-icon-'))).toBe(true)

    const remainingAfterBlue = await readdir(iconDir)
    expect(remainingAfterBlue).toContain(otherExeIcoName)
    expect(remainingAfterBlue).toContain(otherAumiIcoName)
    expect(remainingAfterBlue).toContain(basename(blueIcoPath))
    expect(remainingAfterBlue).not.toContain(replacedIcoName)
    expect(remainingAfterBlue).not.toContain(orphanIcoName)
    expect(remainingAfterBlue).toHaveLength(3)

    await persistWindowsAppIcon('classic', createFakeImage(1), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths,
      shortcutStore: harness.store
    })

    expect(harness.writes).toHaveLength(2)
    expect(harness.writes[1].shortcutPath).toBe(matchingLink)
    expect(harness.shortcuts.get(otherExeLink)?.icon).toBe(otherExeIcoPath)
    expect(harness.shortcuts.get(otherAumiLink)?.icon).toBe(otherAumiIcoPath)
    const remainingAfterClassic = await readdir(iconDir)
    expect(remainingAfterClassic).toContain(otherExeIcoName)
    expect(remainingAfterClassic).toContain(otherAumiIcoName)
    expect(remainingAfterClassic).not.toContain(basename(blueIcoPath))
    expect(remainingAfterClassic).toHaveLength(2)
  })

  it('drops superseded rapid icon switches so only the latest selection lands', async () => {
    const root = await createTempDir()
    const iconDir = join(root, 'app-icon')
    const shortcutPath = join(root, 'Orca.lnk')
    await writeFile(shortcutPath, 'lnk')
    const exePath = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\orca\\Orca.exe'
    const appUserModelId = 'com.stablyai.orca'
    const harness = createShortcutHarness({
      [shortcutPath]: { target: exePath, icon: exePath, iconIndex: 0, appUserModelId }
    })

    const first = persistWindowsAppIcon('watercolor', createFakeImage(400), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths: [shortcutPath],
      shortcutStore: harness.store
    })
    const second = persistWindowsAppIcon('blue', createFakeImage(500), {
      appUserModelId,
      exePath,
      iconDir,
      isDevApp: false,
      platform: 'win32',
      shortcutPaths: [shortcutPath],
      shortcutStore: harness.store
    })
    await Promise.all([first, second])

    expect(harness.writes).toHaveLength(1)
    const finalIco = harness.writes[0].options.icon ?? ''
    const actualIco = await readFile(finalIco)
    // Header(6) + 6 entries(96) = 102; synthetic PNG marker for 256px blue frame sits at +29.
    expect(actualIco.readUInt16LE(4)).toBe(6)
    expect(actualIco.readUInt32BE(131)).toBe(756)
  })
})
