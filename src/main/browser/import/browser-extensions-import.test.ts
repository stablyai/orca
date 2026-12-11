import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  classifyChromiumProfileExtensions,
  isSafeRelativeSubpath
} from './browser-extensions-discovery'
import { formatBatchPromptName } from './browser-extensions-import'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('classifyChromiumProfileExtensions', () => {
  it('classifies enabled Web Store MV3 extensions, filters disabled/internal entries, and resolves localized names safely', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'orca-ext-import-'))
    const outsideDir = await mkdtemp(join(tmpdir(), 'orca-ext-outside-'))
    tempDirs.push(profileDir, outsideDir)

    const okId = 'cjpalhdlnbpafiamejdnhcphjbkeiagm'
    const disabledId = 'gighmmpiobklfepjocnamgkkbiglidom'
    const componentId = 'nkeimhogjdpnpccoofpliimaahmaaome'
    const commandLineId = 'ajkhmmldknmfjnmeedkbkkojgobmljda'
    const unpackedId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const unpackedNoManifestId = 'cccccccccccccccccccccccccccccccc'
    const edgeStoreId = 'dddddddddddddddddddddddddddddddd'
    const mv2Id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const symlinkId = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

    const localeDir = join(profileDir, 'Extensions', okId, '1.0_0', '_locales', 'en')
    await mkdir(localeDir, { recursive: true })
    await writeFile(
      join(localeDir, 'messages.json'),
      JSON.stringify({ extName: { message: 'uBlock Origin Lite' } })
    )

    // Symlinked extension directory pointing outside Extensions/ must not be followed for locale reads.
    const outsideLocale = join(outsideDir, '_locales', 'en')
    await mkdir(outsideLocale, { recursive: true })
    await writeFile(
      join(outsideLocale, 'messages.json'),
      JSON.stringify({ secret: { message: 'LEAKED' } })
    )
    await mkdir(join(profileDir, 'Extensions', symlinkId), { recursive: true })
    await symlink(
      outsideDir,
      join(profileDir, 'Extensions', symlinkId, '1.0_0'),
      process.platform === 'win32' ? 'junction' : undefined
    )

    const classified = await classifyChromiumProfileExtensions(
      {
        [okId]: {
          disable_reasons: [],
          location: 1,
          from_webstore: true,
          path: `${okId}/1.0_0`,
          manifest: {
            name: '__MSG_extName__',
            default_locale: 'en',
            manifest_version: 3,
            update_url: 'https://clients2.google.com/service/update2/crx'
          }
        },
        [symlinkId]: {
          disable_reasons: [],
          location: 1,
          from_webstore: true,
          path: `${symlinkId}/1.0_0`,
          manifest: {
            name: '__MSG_secret__',
            default_locale: 'en',
            manifest_version: 3
          }
        },
        [disabledId]: {
          disable_reasons: [1],
          location: 1,
          from_webstore: true,
          manifest: { name: 'Disabled Ext', manifest_version: 3 }
        },
        [componentId]: {
          disable_reasons: [],
          location: 5,
          manifest: { name: 'Built-in Component', manifest_version: 3 }
        },
        [commandLineId]: {
          disable_reasons: [],
          location: 8
        },
        [unpackedId]: {
          disable_reasons: [],
          location: 4,
          from_webstore: false,
          manifest: { name: 'Local Unpacked', manifest_version: 3 }
        },
        [unpackedNoManifestId]: {
          disable_reasons: [],
          location: 4,
          from_webstore: false
        },
        [edgeStoreId]: {
          disable_reasons: [],
          location: 1,
          from_webstore: true,
          manifest: {
            name: 'Edge Addon',
            manifest_version: 3,
            update_url: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx'
          }
        },
        [mv2Id]: {
          disable_reasons: [],
          location: 1,
          from_webstore: true,
          manifest: { name: 'Legacy MV2', manifest_version: 2 }
        }
      },
      profileDir
    )

    expect(classified).toEqual([
      { kind: 'installable', id: okId, name: 'uBlock Origin Lite' },
      { kind: 'installable', id: symlinkId, name: '__MSG_secret__' },
      {
        kind: 'skipped',
        id: unpackedId,
        name: 'Local Unpacked',
        reason: 'Only Chrome Web Store extensions can be imported'
      },
      {
        kind: 'skipped',
        id: unpackedNoManifestId,
        name: unpackedNoManifestId,
        reason: 'Only Chrome Web Store extensions can be imported'
      },
      {
        kind: 'skipped',
        id: edgeStoreId,
        name: 'Edge Addon',
        reason: 'Only Chrome Web Store extensions can be imported'
      },
      {
        kind: 'skipped',
        id: mv2Id,
        name: 'Legacy MV2',
        reason: 'Manifest V2 extensions are no longer supported'
      }
    ])
  })

  it('rejects path traversal and absolute candidates in isSafeRelativeSubpath', () => {
    const root = join(tmpdir(), 'profile', 'Extensions')
    expect(isSafeRelativeSubpath(root, '../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'a/../../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, join(tmpdir(), 'outside'))).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext\0/1.0')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext/1.0_0')).toBe(join(root, 'ext', '1.0_0'))
  })

  it('resolves localized extension names from UTF-8 BOM-prefixed messages.json', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'orca-ext-import-bom-'))
    tempDirs.push(profileDir)

    const bomExtId = 'abcdefghijklmnopabcdefghijklmnop'
    const localeDir = join(profileDir, 'Extensions', bomExtId, '2.0_0', '_locales', 'en')
    await mkdir(localeDir, { recursive: true })
    await writeFile(
      join(localeDir, 'messages.json'),
      `\uFEFF${JSON.stringify({ extName: { message: 'BOM Localized Extension' } })}`
    )
    const classified = await classifyChromiumProfileExtensions(
      {
        [bomExtId]: {
          disable_reasons: [],
          location: 1,
          from_webstore: true,
          path: `${bomExtId}/2.0_0`,
          manifest: {
            name: '__MSG_extName__',
            default_locale: 'en',
            manifest_version: 3,
            update_url: 'https://clients2.google.com/service/update2/crx'
          }
        }
      },
      profileDir
    )
    expect(classified).toEqual([
      { kind: 'installable', id: bomExtId, name: 'BOM Localized Extension' }
    ])
  })
})

describe('formatBatchPromptName', () => {
  it('keeps English output byte-identical, localizes supported locales, and guards invalid tags', () => {
    expect(formatBatchPromptName([], 'en')).toBe('')
    expect(formatBatchPromptName(['One'], 'en')).toBe('One')
    expect(formatBatchPromptName(['One', 'Two'], 'en')).toBe('One and Two')
    expect(formatBatchPromptName(['One', 'Two', 'Three'], 'en')).toBe('One, Two, and Three')
    expect(formatBatchPromptName(['One', 'Two', 'Three'], 'zh-Hant')).toBe('One、Two和Three')
    expect(formatBatchPromptName(['One', 'Two', 'Three'], 'x-pseudo')).toBe('One, Two, and Three')
    expect(formatBatchPromptName(['One', 'Two', 'Three'], 'plugin_bad')).toBe('One, Two, and Three')
    expect(formatBatchPromptName(['One', 'Two', 'Three'], '')).toBe('One, Two, and Three')
  })
})
