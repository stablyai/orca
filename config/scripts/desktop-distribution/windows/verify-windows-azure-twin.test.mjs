import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPackage } from '@electron/asar'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AZURE_EXPECTED_PUBLISHER_CN,
  buildTwinR2Keys,
  parseDistinguishedNameForUpdater,
  verifyAppUpdateYmlContent,
  verifyAsarPackageJson,
  verifyAzureSignatureRecord,
  verifyExtractedAzureTwinPayload
} from './verify-windows-azure-twin.mjs'
import { readWindowsSigningProvider } from '../../../../src/main/telemetry/signing-provider'
import { mergeAppOpenedProps } from '../../../../src/main/telemetry/app-opened-props'
import { getDefaultSettings } from '../../../../src/shared/orca-profiles/constants'

const require = createRequire(import.meta.url)
const { buildElectronBuilderExtraMetadata } = require('./windows-pe-short-version.cjs')

const tempDirs = []

function makeMinimalPeHeader(machine) {
  const buf = Buffer.alloc(128)
  buf[0] = 0x4d
  buf[1] = 0x5a
  buf.writeUInt32LE(64, 60)
  buf.write('PE\0\0', 64, 'ascii')
  buf.writeUInt16LE(machine, 68)
  return buf
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('verify-windows-azure-twin', () => {
  it('enforces exact CN matching and RFC 3161 timestamp presence', () => {
    const validSubject =
      'CN=Lovecast Inc. d/b/a Stably AI, O=Lovecast Inc. d/b/a Stably AI, L=San Francisco, S=California, C=US'
    expect(parseDistinguishedNameForUpdater(validSubject).get('CN')).toBe(
      AZURE_EXPECTED_PUBLISHER_CN
    )
    expect(
      verifyAzureSignatureRecord({
        status: 'Valid',
        signerSubject: validSubject,
        hasTimestamp: true
      }).cn
    ).toBe(AZURE_EXPECTED_PUBLISHER_CN)

    expect(() =>
      verifyAzureSignatureRecord({
        status: 'Valid',
        signerSubject: `${validSubject.replace('Stably AI', 'Stably AI Fake')}`,
        hasTimestamp: true
      })
    ).toThrow(/CN mismatch/)

    expect(() =>
      verifyAzureSignatureRecord({
        status: 'Valid',
        signerSubject: validSubject,
        hasTimestamp: false
      })
    ).toThrow(/TimeStamperCertificate/)

    expect(() =>
      verifyAzureSignatureRecord({
        status: 'NotSigned',
        signerSubject: validSubject,
        hasTimestamp: true
      })
    ).toThrow(/not Valid/)
  })

  it('requires dual bridge publisherName list in packaged app-update.yml', () => {
    const dualYaml = [
      'owner: stablyai',
      'repo: orca',
      'provider: github',
      'releaseType: draft',
      'publisherName:',
      '  - SignPath Foundation',
      '  - Lovecast Inc. d/b/a Stably AI'
    ].join('\n')
    expect(verifyAppUpdateYmlContent(dualYaml, { arch: 'x64' }).publisherName).toEqual([
      'SignPath Foundation',
      'Lovecast Inc. d/b/a Stably AI'
    ])

    expect(() => verifyAppUpdateYmlContent(dualYaml, { arch: 'arm64' })).toThrow(/channel mismatch/)
    expect(
      verifyAppUpdateYmlContent(`${dualYaml}\nchannel: latest-arm64\n`, { arch: 'arm64' }).channel
    ).toBe('latest-arm64')

    const azureOnlyYaml = dualYaml.replace('  - SignPath Foundation\n', '')
    expect(() => verifyAppUpdateYmlContent(azureOnlyYaml, { arch: 'x64' })).toThrow(
      /publisherName mismatch/
    )
  })

  it('computes isolated R2 paths and rejects non-stable release tags', () => {
    expect(buildTwinR2Keys({ mode: 'release', tag: 'v1.4.311', arch: 'x64' })).toEqual({
      exeName: 'orca-windows-setup.exe',
      versionedExeKey: 'releases/v1.4.311/azure/orca-windows-setup.exe',
      latestExeKey: 'latest/azure/orca-windows-setup.exe',
      versionedMetaKey: 'releases/v1.4.311/azure/release.json',
      latestMetaKey: 'latest/azure/release.json'
    })

    expect(buildTwinR2Keys({ mode: 'test', runId: '49252973114', arch: 'x64' })).toEqual({
      exeName: 'orca-windows-setup.exe',
      versionedExeKey: 'test/azure-twin/49252973114/orca-windows-setup.exe',
      latestExeKey: null,
      versionedMetaKey: 'test/azure-twin/49252973114/metadata.json',
      latestMetaKey: null
    })

    expect(() => buildTwinR2Keys({ mode: 'release', tag: 'v1.4.311-rc.1', arch: 'x64' })).toThrow(
      /non-stable release tag/
    )
  })

  it('rejects malformed ASAR archives whose outer Pickle payload length is corrupted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-azure-asar-'))
    tempDirs.push(root)
    const srcDir = join(root, 'src')
    const extractDir = join(root, 'extracted')
    mkdirSync(srcDir, { recursive: true })
    mkdirSync(join(extractDir, 'resources'), { recursive: true })
    writeFileSync(
      join(srcDir, 'package.json'),
      JSON.stringify({ version: '1.4.311', orcaSigningProvider: 'azure' })
    )
    const asarPath = join(extractDir, 'resources', 'app.asar')
    await createPackage(srcDir, asarPath)
    writeFileSync(
      join(extractDir, 'resources', 'app-update.yml'),
      [
        'owner: stablyai',
        'repo: orca',
        'provider: github',
        'publisherName:',
        '  - SignPath Foundation',
        '  - Lovecast Inc. d/b/a Stably AI'
      ].join('\n')
    )
    writeFileSync(join(extractDir, 'Orca.exe'), makeMinimalPeHeader(0x8664))

    expect(
      verifyExtractedAzureTwinPayload({
        extractDir,
        arch: 'x64',
        expectedVersion: '1.4.311',
        expectedSigningProvider: 'azure'
      }).signingProvider
    ).toBe('azure')

    // Zeroing only the first four bytes corrupts the outer Pickle payload length that @electron/asar validates.
    // Write to a fresh path because @electron/asar caches parsed archives by file path.
    const corruptExtractDir = join(root, 'extracted-corrupt')
    mkdirSync(join(corruptExtractDir, 'resources'), { recursive: true })
    const corrupted = Buffer.from(readFileSync(asarPath))
    corrupted.writeUInt32LE(0, 0)
    writeFileSync(join(corruptExtractDir, 'resources', 'app.asar'), corrupted)
    writeFileSync(
      join(corruptExtractDir, 'resources', 'app-update.yml'),
      readFileSync(join(extractDir, 'resources', 'app-update.yml'))
    )
    writeFileSync(join(corruptExtractDir, 'Orca.exe'), makeMinimalPeHeader(0x8664))

    expect(() =>
      verifyExtractedAzureTwinPayload({
        extractDir: corruptExtractDir,
        arch: 'x64',
        expectedVersion: '1.4.311',
        expectedSigningProvider: 'azure'
      })
    ).toThrow()
  })

  it('round-trips build-time orcaSigningProvider metadata and strips spoofed caller values off Windows', async () => {
    const azureMeta = buildElectronBuilderExtraMetadata({
      packageVersion: '1.4.311',
      isWindowsBuild: true,
      windowsSigningProvider: 'azure'
    })
    expect(azureMeta.orcaSigningProvider).toBe('azure')
    expect(
      verifyAsarPackageJson(
        { version: '1.4.311', ...azureMeta },
        { expectedVersion: '1.4.311', expectedSigningProvider: 'azure' }
      ).orcaSigningProvider
    ).toBe('azure')

    const signpathMeta = buildElectronBuilderExtraMetadata({
      packageVersion: '1.4.311',
      isWindowsBuild: true,
      windowsSigningProvider: 'signpath'
    })
    expect(signpathMeta.orcaSigningProvider).toBe('signpath')

    const defaultWinMeta = buildElectronBuilderExtraMetadata({
      packageVersion: '1.4.311',
      isWindowsBuild: true
    })
    expect(defaultWinMeta.orcaSigningProvider).toBe('unsigned')

    const macMeta = buildElectronBuilderExtraMetadata({
      packageVersion: '1.4.311',
      isWindowsBuild: false,
      windowsSigningProvider: 'azure'
    })
    expect(macMeta.orcaSigningProvider).toBeUndefined()

    expect(() =>
      buildElectronBuilderExtraMetadata({
        packageVersion: '1.4.311',
        isWindowsBuild: true,
        windowsSigningProvider: 'bogus'
      })
    ).toThrow(/Invalid ORCA_WINDOWS_SIGNING_PROVIDER/)

    const dir = mkdtempSync(join(tmpdir(), 'orca-signing-provider-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ orcaSigningProvider: 'azure' }))

    expect(await readWindowsSigningProvider({ platform: 'win32', appPath: dir })).toBe('azure')
    expect(await readWindowsSigningProvider({ platform: 'darwin', appPath: dir })).toBeUndefined()
    expect(await readWindowsSigningProvider({ platform: 'linux', appPath: dir })).toBeUndefined()

    writeFileSync(join(dir, 'package.json'), JSON.stringify({}))
    expect(await readWindowsSigningProvider({ platform: 'win32', appPath: dir })).toBe('unsigned')

    const settings = getDefaultSettings('/home')
    const macMerged = mergeAppOpenedProps({ signing_provider: 'azure' }, settings, 'darwin')
    expect('signing_provider' in macMerged).toBe(false)
    const linuxMerged = mergeAppOpenedProps({ signing_provider: 'azure' }, settings, 'linux')
    expect('signing_provider' in linuxMerged).toBe(false)
    const winMerged = mergeAppOpenedProps({ signing_provider: 'azure' }, settings, 'win32')
    expect(winMerged.signing_provider).toBe('unsigned')
  })
})
