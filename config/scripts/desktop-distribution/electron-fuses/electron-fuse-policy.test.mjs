import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  applyElectronFuses,
  electronFuseFlipConfig,
  electronFuseProblems,
  packagedElectronFuseProblems,
  readElectronFuseWires,
  windowsAsarIntegrityProblems
} = require('./electron-fuse-policy.cjs')
// The libraries electron-builder flips fuses and writes the Windows integrity resource with.
const builderRequire = createRequire(require.resolve('app-builder-lib'))
const { flipFuses } = builderRequire('@electron/fuses')
const { NtExecutable, NtExecutableResource } = builderRequire('resedit')

const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
// Electron 45's shipped wire: version 1, nine fuses.
const STOCK_WIRE = '101100011'
// Orca's wire on Windows while its builds carry no asar hash: the integrity fuse stays off.
const WINDOWS_WIRE = '101001011'

function binaryWith(...wires) {
  return Buffer.concat(
    wires.flatMap((states) => [
      Buffer.from('\u0000padding\u0000'),
      Buffer.from(SENTINEL),
      Buffer.from([1, states.length]),
      Buffer.from(states, 'latin1')
    ])
  )
}

// A PE whose resources hold the fuse wire and, when given, builder's integrity resource.
function orcaExe({ wire, integrity, resourceName = 'ELECTRONASAR' }) {
  const executable = NtExecutable.createEmpty()
  const resource = NtExecutableResource.from(executable)
  const resourceEntry = (type, id, bin) => ({ type, id, lang: 1033, codepage: 1200, bin })
  resource.entries.push(resourceEntry(10, 1, binaryWith(wire)))
  if (integrity) {
    const bin = Buffer.from(JSON.stringify(integrity))
    resource.entries.push(resourceEntry('INTEGRITY', resourceName, bin))
  }
  resource.outputResource(executable)
  return Buffer.from(executable.generate())
}

let directory
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-electron-fuses-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

describe('electronFuseProblems', () => {
  it('names every fuse stock Electron leaves open', () => {
    expect(electronFuseProblems(binaryWith(STOCK_WIRE))).toEqual([
      'EnableNodeCliInspectArguments is Enabled, expected Disabled',
      'EnableEmbeddedAsarIntegrityValidation is Disabled, expected Enabled',
      'OnlyLoadAppFromAsar is Disabled, expected Enabled'
    ])
  })

  it('accepts the wire the flip config produces and leaves unlisted fuses alone', async () => {
    const binaryPath = join(directory, 'orca')
    writeFileSync(binaryPath, binaryWith(STOCK_WIRE))
    await flipFuses(binaryPath, electronFuseFlipConfig())
    const binary = readFileSync(binaryPath)
    expect(electronFuseProblems(binary)).toEqual([])
    expect(Buffer.from(readElectronFuseWires(binary)[0].states).toString('latin1')).toBe(
      '101011011'
    )
  })

  it('checks each slice of a universal binary', () => {
    expect(electronFuseProblems(binaryWith('101011011', '101111011'))).toEqual([
      'slice 1: EnableNodeCliInspectArguments is Enabled, expected Disabled'
    ])
  })

  it('fails a binary without a fuse wire, of another wire version, or with too few fuses', () => {
    expect(electronFuseProblems(Buffer.from('not electron'))).toEqual([
      'no Electron fuse wire found'
    ])
    const version2 = binaryWith('101011011')
    version2[version2.indexOf(SENTINEL) + SENTINEL.length] = 2
    expect(electronFuseProblems(version2)).toEqual(['fuse wire version is 2, expected 1'])
    expect(electronFuseProblems(binaryWith('1010'))).toEqual([
      'EnableEmbeddedAsarIntegrityValidation is missing, expected Enabled',
      'OnlyLoadAppFromAsar is missing, expected Enabled'
    ])
  })

  it('fails when RunAsNode, which the orca CLI needs, is off', () => {
    expect(electronFuseProblems(binaryWith('001011011'))).toEqual([
      'RunAsNode is Disabled, expected Enabled'
    ])
  })

  it('fails when NODE_OPTIONS, which also carries NODE_EXTRA_CA_CERTS to agents, is off', () => {
    expect(electronFuseProblems(binaryWith('100011011'))).toEqual([
      'EnableNodeOptionsEnvironmentVariable is Disabled, expected Enabled'
    ])
  })

  it('expects the integrity fuse off on Windows, whose Orca.exe carries no asar hash for now', () => {
    expect(electronFuseProblems(binaryWith(WINDOWS_WIRE), 'win32')).toEqual([])
    // Electron aborts at launch with the fuse on and no hash to check app.asar against.
    expect(electronFuseProblems(binaryWith('101011011'), 'win32')).toEqual([
      'EnableEmbeddedAsarIntegrityValidation is Enabled, expected Disabled'
    ])
  })
})

describe('packagedElectronFuseProblems', () => {
  function writeMacApp(wire, infoPlist) {
    const app = join(directory, 'Orca.app')
    const framework = join(app, 'Contents', 'Frameworks', 'Electron Framework.framework')
    mkdirSync(framework, { recursive: true })
    writeFileSync(join(framework, 'Electron Framework'), binaryWith(wire))
    writeFileSync(join(app, 'Contents', 'Info.plist'), infoPlist)
    return app
  }

  // What builder's createMacApp writes for each archive it hashes.
  function integrityPlist(integrity) {
    const entries = Object.entries(integrity)
      .map(
        ([file, { algorithm, hash }]) =>
          `<key>${file}</key><dict><key>algorithm</key><string>${algorithm}</string>` +
          `<key>hash</key><string>${hash}</string></dict>`
      )
      .join('')
    return `<?xml version="1.0"?><plist version="1.0"><dict><key>ElectronAsarIntegrity</key><dict>${entries}</dict></dict></plist>`
  }

  it('reads a macOS app through its Electron framework and its app.asar hash in Info.plist', () => {
    const plist = integrityPlist({ 'Resources/app.asar': { algorithm: 'SHA256', hash: 'abc123' } })
    expect(packagedElectronFuseProblems(writeMacApp('101011011', plist))).toEqual([])
  })

  it('fails a macOS app whose Info.plist lacks the app.asar hash Electron needs', () => {
    const missing = ['Info.plist has no SHA256 ElectronAsarIntegrity entry for Resources/app.asar']
    for (const plist of [
      '<plist/>',
      integrityPlist({}),
      integrityPlist({ 'Resources/other.asar': { algorithm: 'SHA256', hash: 'abc123' } }),
      integrityPlist({ 'Resources/app.asar': { algorithm: 'MD5', hash: 'abc123' } }),
      integrityPlist({ 'Resources/app.asar': { algorithm: 'SHA256', hash: '' } })
    ]) {
      expect(packagedElectronFuseProblems(writeMacApp('101011011', plist))).toEqual(missing)
    }
  })

  function writeOrcaExe(options) {
    const exe = join(directory, 'Orca.exe')
    writeFileSync(exe, orcaExe({ wire: WINDOWS_WIRE, ...options }))
    return exe
  }
  // The check Orca.exe gets once WINDOWS_ASAR_INTEGRITY is back on.
  const exeIntegrityProblems = (options) =>
    windowsAsarIntegrityProblems(orcaExe({ wire: WINDOWS_WIRE, ...options }))

  it('passes an Orca.exe without an asar hash only with the integrity fuse off', () => {
    expect(packagedElectronFuseProblems(writeOrcaExe({}))).toEqual([])
    expect(packagedElectronFuseProblems(writeOrcaExe({ wire: '101011011' }))).toEqual([
      'EnableEmbeddedAsarIntegrityValidation is Enabled, expected Disabled'
    ])
  })

  it('needs the resources\\app.asar entry of the integrity resource builder writes into Orca.exe', () => {
    const appAsar = { file: 'resources\\app.asar', alg: 'SHA256', value: 'abc123' }
    expect(exeIntegrityProblems({ integrity: [appAsar] })).toEqual([])
    // Electron lowercases both sides before it compares.
    const upperCase = { ...appAsar, file: 'Resources\\App.asar', alg: 'sha256' }
    expect(exeIntegrityProblems({ integrity: [upperCase] })).toEqual([])
  })

  it('fails an Orca.exe whose integrity resource has no usable app.asar entry', () => {
    const missing = ['the executable has no ElectronAsar integrity entry for resources\\app.asar']
    const appAsar = { file: 'resources\\app.asar', alg: 'SHA256', value: 'abc123' }
    for (const options of [
      {},
      { integrity: [] },
      { integrity: [{ ...appAsar, file: 'resources\\other.asar' }] },
      { integrity: [{ ...appAsar, alg: 'MD5' }] },
      { integrity: [{ ...appAsar, value: '' }] },
      // The right JSON under another resource name is not the one Electron loads.
      { integrity: [appAsar], resourceName: 'OTHER' }
    ]) {
      expect(exeIntegrityProblems(options)).toEqual(missing)
    }
  })

  it('reads a signed Orca.exe, as the release check after SignPath does', () => {
    const appAsar = { file: 'resources\\app.asar', alg: 'SHA256', value: 'abc123' }
    const exe = writeOrcaExe({ integrity: [appAsar] })
    // A made-up WIN_CERTIFICATE at the end, with the security directory pointing at it.
    const unsigned = readFileSync(exe)
    const certificate = Buffer.alloc(16)
    certificate.writeUInt32LE(certificate.length, 0)
    certificate.writeUInt16LE(0x0200, 4)
    certificate.writeUInt16LE(0x0002, 6)
    const signed = Buffer.concat([unsigned, certificate])
    const peHeader = signed.readUInt32LE(0x3c)
    const optionalHeaderSize = signed.readUInt16LE(peHeader + 24) === 0x20b ? 112 : 96
    const securityDirectory = peHeader + 24 + optionalHeaderSize + 4 * 8
    signed.writeUInt32LE(unsigned.length, securityDirectory)
    signed.writeUInt32LE(certificate.length, securityDirectory + 4)
    writeFileSync(exe, signed)
    expect(packagedElectronFuseProblems(exe)).toEqual([])
    expect(windowsAsarIntegrityProblems(signed)).toEqual([])
  })

  it('fails an Orca.exe that is not a PE executable', () => {
    expect(windowsAsarIntegrityProblems(binaryWith(WINDOWS_WIRE))).toEqual([
      expect.stringMatching(/^the executable's resources could not be read: /)
    ])
  })

  it('reports a missing binary', () => {
    expect(packagedElectronFuseProblems(join(directory, 'orca'))).toEqual([
      `missing ${join(directory, 'orca')}`
    ])
  })
})

describe('applyElectronFuses', () => {
  function linuxContext(addElectronFuses) {
    writeFileSync(join(directory, 'orca'), binaryWith(STOCK_WIRE))
    return {
      appOutDir: directory,
      electronPlatformName: 'linux',
      packager: { executableName: 'orca', addElectronFuses }
    }
  }

  it('flips the packaged binary through builder and passes the read-back', async () => {
    const context = linuxContext((_context, config) => flipFuses(join(directory, 'orca'), config))
    await applyElectronFuses(context)
    expect(electronFuseProblems(readFileSync(join(directory, 'orca')))).toEqual([])
  })

  it('fails packaging when the flip did not reach the binary', async () => {
    await expect(applyElectronFuses(linuxContext(async () => {}))).rejects.toThrow(
      'EnableNodeCliInspectArguments is Enabled, expected Disabled'
    )
  })

  it('keeps builder from restoring a cached Orca.exe that has other fuses', async () => {
    const { BuildCacheManager } = builderRequire('./util/cacheManager')
    const appOutDir = join(directory, 'win-unpacked')
    const exe = join(appOutDir, 'Orca.exe')
    mkdirSync(appOutDir)
    // Builder writes no asar hash into Orca.exe while WINDOWS_ASAR_INTEGRITY is off.
    const stockExe = orcaExe({ wire: STOCK_WIRE })
    const x64 = 1
    // Builder keys the cache on app.asar, icon and signing config, none of which the fuses change.
    const cacheKey = 'same app, icon and signing config'
    // An earlier build, before this fuse policy, signed and cached a stock Orca.exe.
    writeFileSync(exe, stockExe)
    const earlierBuild = new BuildCacheManager(directory, exe, x64)
    await earlierBuild.copyIfValid(cacheKey)
    await earlierBuild.save()

    writeFileSync(exe, stockExe)
    await applyElectronFuses({
      appOutDir,
      outDir: directory,
      arch: x64,
      electronPlatformName: 'win32',
      packager: {
        appInfo: { productFilename: 'Orca' },
        addElectronFuses: (_context, config) => flipFuses(exe, config)
      }
    })
    // Builder's signing step runs after afterPack and looks the cache up with the same key.
    expect(await new BuildCacheManager(directory, exe, x64).copyIfValid(cacheKey)).toBe(false)
    expect(packagedElectronFuseProblems(exe)).toEqual([])
  })
})
