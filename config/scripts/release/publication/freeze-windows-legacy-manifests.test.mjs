import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { readManifestDaemonProtocolVersion } from '../../../../src/shared/updater/daemon-protocol-downgrade.ts'
import { extractManifestAssetNames } from './verify-release-required-assets.mjs'
import {
  CANONICAL_RELEASE_REPO,
  assertBridgeClientRef,
  buildFrozenWindowsInstallerUrl,
  freezeWindowsLegacyManifest,
  validateFrozenWindowsLegacyManifest
} from './freeze-windows-legacy-manifests.mjs'

function makeManifest({ version, installerName, daemonProtocolVersion = 64, eol = '\n' }) {
  const bytes = Buffer.from(`installer-${version}-${installerName}`)
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const lines = [
    `version: ${version}`,
    'files:',
    `  - url: ${installerName}`,
    `    sha512: ${sha512}`,
    `    size: ${bytes.length}`,
    '    blockMapSize: 4096',
    `path: ${installerName}`,
    `sha512: ${sha512}`,
    'vendor:',
    `  daemonProtocolVersion: ${daemonProtocolVersion}`,
    "releaseDate: '2026-12-11T00:00:00.000Z'",
    ''
  ]
  return { text: lines.join(eol), sha512, size: bytes.length }
}

describe('freeze-windows-legacy-manifests', () => {
  let rootDir

  afterEach(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  it('rewrites files[].url and path to immutable absolute URLs while preserving checksums and metadata', () => {
    const bridgeTag = 'v1.4.310'
    const x64 = makeManifest({
      version: '1.4.310',
      installerName: 'orca-windows-setup.exe',
      daemonProtocolVersion: 65,
      eol: '\r\n'
    })
    const frozen = freezeWindowsLegacyManifest(x64.text, {
      bridgeTag,
      expectedInstaller: 'orca-windows-setup.exe'
    })
    const expectedUrl = buildFrozenWindowsInstallerUrl({
      bridgeTag,
      installerName: 'orca-windows-setup.exe'
    })

    expect(expectedUrl).toBe(
      'https://github.com/stablyai/orca/releases/download/v1.4.310/orca-windows-setup.exe'
    )
    expect(frozen.includes('\r\n')).toBe(true)

    const parsed = parse(frozen)
    expect(parsed.version).toBe('1.4.310')
    expect(parsed.path).toBe(expectedUrl)
    expect(parsed.files[0].url).toBe(expectedUrl)
    expect(parsed.files[0].sha512).toBe(x64.sha512)
    expect(parsed.files[0].size).toBe(x64.size)
    expect(parsed.files[0].blockMapSize).toBe(4096)
    expect(readManifestDaemonProtocolVersion(parsed)).toBe(65)

    // electron-updater resolves file URLs with new URL(file.url, baseUrl); absolute URL overrides base tag.
    const newerFeedBase = new URL('https://github.com/stablyai/orca/releases/download/v1.4.320/')
    expect(new URL(parsed.files[0].url, newerFeedBase).href).toBe(expectedUrl)
    expect(extractManifestAssetNames(frozen)).toEqual(['orca-windows-setup.exe'])

    expect(
      validateFrozenWindowsLegacyManifest(frozen, {
        bridgeTag,
        expectedInstaller: 'orca-windows-setup.exe'
      })
    ).toEqual({
      version: '1.4.310',
      url: expectedUrl,
      sha512: x64.sha512,
      size: x64.size,
      blockMapSize: 4096
    })

    // Idempotent when run on an already-frozen manifest.
    expect(
      freezeWindowsLegacyManifest(frozen, {
        bridgeTag,
        expectedInstaller: 'orca-windows-setup.exe'
      })
    ).toBe(frozen)
  })

  it('rejects freezing an older carried-forward ARM64 manifest onto a newer bridge tag', () => {
    const carriedArm64 = makeManifest({
      version: '1.4.304',
      installerName: 'orca-windows-setup-arm64.exe'
    })
    expect(() =>
      freezeWindowsLegacyManifest(carriedArm64.text, {
        bridgeTag: 'v1.4.310',
        expectedInstaller: 'orca-windows-setup-arm64.exe'
      })
    ).toThrow(/release_windows_arm64=true/)
  })

  it('rejects non-canonical release repos and verifies the bridge client source ref', () => {
    expect(CANONICAL_RELEASE_REPO).toBe('stablyai/orca')
    expect(() =>
      buildFrozenWindowsInstallerUrl({
        repo: 'stablyai/orca-private',
        bridgeTag: 'v1.4.310',
        installerName: 'orca-windows-setup.exe'
      })
    ).toThrow(/stablyai\/orca/)

    expect(() => assertBridgeClientRef(process.cwd())).not.toThrow()

    rootDir = mkdtempSync(join(tmpdir(), 'orca-old-ref-'))
    mkdirSync(join(rootDir, 'config'), { recursive: true })
    mkdirSync(join(rootDir, 'src', 'shared', 'updater'), { recursive: true })
    writeFileSync(
      join(rootDir, 'config', 'electron-builder.config.cjs'),
      "publisherName: 'SignPath Foundation'\n"
    )
    writeFileSync(
      join(rootDir, 'src', 'shared', 'updater', 'release-channel.ts'),
      "export const WINDOWS_ARM64_UPDATE_CHANNEL = 'latest-arm64'\n"
    )
    expect(() => assertBridgeClientRef(rootDir)).toThrow(/Lovecast Inc\. d\/b\/a Stably AI/)
  })
})
