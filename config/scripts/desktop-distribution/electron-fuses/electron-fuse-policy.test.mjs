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
  readElectronFuseWires
} = require('./electron-fuse-policy.cjs')
// The library electron-builder's addElectronFuses loads.
const { flipFuses } = createRequire(require.resolve('app-builder-lib'))('@electron/fuses')

const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
// Electron 45's shipped wire: version 1, nine fuses.
const STOCK_WIRE = '101100011'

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

  it('reads a macOS app through its Electron framework and needs the asar hash in Info.plist', () => {
    const plist = '<plist><dict><key>ElectronAsarIntegrity</key><dict/></dict></plist>'
    expect(packagedElectronFuseProblems(writeMacApp('101011011', plist))).toEqual([])
    expect(packagedElectronFuseProblems(writeMacApp('101011011', '<plist/>'))).toEqual([
      'Info.plist has no ElectronAsarIntegrity entry'
    ])
  })

  it('needs the asar integrity resource builder writes into Orca.exe', () => {
    const exe = join(directory, 'Orca.exe')
    const resource = JSON.stringify([{ file: 'resources\\app.asar', alg: 'SHA256', value: 'abc' }])
    writeFileSync(exe, Buffer.concat([binaryWith('101011011'), Buffer.from(resource)]))
    expect(packagedElectronFuseProblems(exe)).toEqual([])
    writeFileSync(exe, binaryWith('101011011'))
    expect(packagedElectronFuseProblems(exe)).toEqual([
      'the executable has no ElectronAsar integrity resource'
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
})
