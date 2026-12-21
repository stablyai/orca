import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { extractManifestAssetNames } from '../../release/publication/verify-release-required-assets.mjs'
import { formatManifestYaml, mergeManifests } from './adhoc-mac-manifests.mjs'

const HASH_ARM_ZIP = `${'A'.repeat(86)}==`
const HASH_ARM_DMG = `${'B'.repeat(86)}==`
const HASH_X64_ZIP = `${'C'.repeat(86)}==`
const HASH_X64_DMG = `${'D'.repeat(86)}==`

function makeRecords(overrides = {}) {
  const version = overrides.version ?? '1.4.305'
  const armManifest = {
    version,
    files: [
      { url: `Orca-${version}-arm64-mac.zip`, sha512: HASH_ARM_ZIP, size: 1001 },
      { url: 'quibo-macos-arm64.dmg', sha512: HASH_ARM_DMG, size: 1002 }
    ],
    path: `Orca-${version}-arm64-mac.zip`,
    sha512: HASH_ARM_ZIP,
    vendor: { daemonProtocolVersion: 74 },
    releaseDate: '2026-12-11T09:44:47.272Z',
    minimumSystemVersion: '22.5.0',
    ...overrides.armManifest
  }
  const x64Manifest = {
    version,
    files: [
      { url: `Orca-${version}-mac.zip`, sha512: HASH_X64_ZIP, size: 2001 },
      { url: 'quibo-macos-x64.dmg', sha512: HASH_X64_DMG, size: 2002 }
    ],
    path: `Orca-${version}-mac.zip`,
    sha512: HASH_X64_ZIP,
    vendor: { daemonProtocolVersion: 74 },
    releaseDate: '2026-12-11T09:45:01.100Z',
    minimumSystemVersion: '22.5.0',
    ...overrides.x64Manifest
  }
  const records = [
    {
      arch: 'arm64',
      manifest: armManifest,
      assets: [
        { name: `Orca-${version}-arm64-mac.zip`, size: 1001 },
        { name: `Orca-${version}-arm64-mac.zip.blockmap`, size: 11 },
        { name: 'quibo-macos-arm64.dmg', size: 1002 },
        { name: 'quibo-macos-arm64.dmg.blockmap', size: 12 }
      ]
    },
    {
      arch: 'x64',
      manifest: x64Manifest,
      assets: [
        { name: `Orca-${version}-mac.zip`, size: 2001 },
        { name: `Orca-${version}-mac.zip.blockmap`, size: 21 },
        { name: 'quibo-macos-x64.dmg', size: 2002 },
        { name: 'quibo-macos-x64.dmg.blockmap', size: 22 }
      ]
    }
  ]
  const uploaded = records.flatMap((record) => record.assets)
  return { version, records, uploaded }
}

describe('adhoc-mac-manifests', () => {
  it('merges both architectures into YAML that round-trips and satisfies release asset checks', () => {
    const { version, records, uploaded } = makeRecords()
    const merged = mergeManifests(records, version, uploaded)
    const yamlText = `${formatManifestYaml(merged)}\n`

    expect(parse(yamlText)).toEqual(merged)
    expect(yamlText).toMatch(/^minimumSystemVersion:\s*22\.5\.0$/m)
    expect(extractManifestAssetNames(yamlText).sort()).toEqual([
      'Orca-1.4.305-arm64-mac.zip',
      'Orca-1.4.305-mac.zip',
      'quibo-macos-arm64.dmg',
      'quibo-macos-x64.dmg'
    ])
  })

  it('rejects mismatched minimumSystemVersion or vendor metadata across architectures', () => {
    const minOsMismatch = makeRecords({ x64Manifest: { minimumSystemVersion: '23.0.0' } })
    expect(() =>
      mergeManifests(minOsMismatch.records, minOsMismatch.version, minOsMismatch.uploaded)
    ).toThrow(/minimumSystemVersion/)

    const vendorMismatch = makeRecords({ x64Manifest: { vendor: { daemonProtocolVersion: 75 } } })
    expect(() =>
      mergeManifests(vendorMismatch.records, vendorMismatch.version, vendorMismatch.uploaded)
    ).toThrow(/vendor/)
  })

  it('supports local-only merge validation when remote assets are omitted', () => {
    const { version, records } = makeRecords()
    const merged = mergeManifests(records, version, null)
    expect(merged.files).toHaveLength(4)
  })
})
