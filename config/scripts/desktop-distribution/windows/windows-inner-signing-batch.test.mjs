import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectInnerSigningCacheKeys,
  combineInnerSigningBatch,
  parseArchesArg,
  peMatchesUnsignedSource,
  pruneSignedPeCache
} from './windows-inner-signing-batch.mjs'

const require = createRequire(import.meta.url)
const {
  buildElectronBuilderExtraMetadata,
  deriveWindowsShortVersionMetadata,
  isWindowsElectronBuilderTarget
} = require('./windows-pe-short-version.cjs')

function makeSyntheticUnsignedPe(payloadText, { pe32Plus = true, extraTailBytes = 0 } = {}) {
  const peOffset = 0x80
  const optOffset = peOffset + 24
  const headerSize = optOffset + (pe32Plus ? 240 : 224)
  const payload = Buffer.from(payloadText, 'utf8')
  const buf = Buffer.alloc(headerSize + payload.length + extraTailBytes)
  buf[0] = 0x4d
  buf[1] = 0x5a
  buf.writeUInt32LE(peOffset, 0x3c)
  buf.write('PE\0\0', peOffset, 'ascii')
  buf.writeUInt16LE(pe32Plus ? 0x20b : 0x10b, optOffset)
  buf.writeUInt32LE(16, optOffset + (pe32Plus ? 108 : 92))
  payload.copy(buf, headerSize)
  return buf
}

function makeSyntheticSignedPe(unsignedBuf, certBytes = Buffer.from('FAKE_PKCS7_CERT_DATA')) {
  const peOffset = unsignedBuf.readUInt32LE(0x3c)
  const optOffset = peOffset + 24
  const isPe32Plus = unsignedBuf.readUInt16LE(optOffset) === 0x20b
  const padLen = (8 - (unsignedBuf.length % 8)) % 8
  const certOffset = unsignedBuf.length + padLen
  const signed = Buffer.concat([unsignedBuf, Buffer.alloc(padLen), certBytes])
  signed.writeUInt32LE(0x12345678, optOffset + 64) // updated PE CheckSum
  const certDirOffset = optOffset + (isPe32Plus ? 144 : 128)
  signed.writeUInt32LE(certOffset, certDirOffset)
  signed.writeUInt32LE(certBytes.length, certDirOffset + 4)
  return signed
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

describe('windows-pe-short-version', () => {
  it('pins shortVersion and shortVersionWindows to major.minor across patch and prerelease bumps', () => {
    expect(deriveWindowsShortVersionMetadata('1.4.301')).toEqual({
      shortVersion: '1.4.0',
      shortVersionWindows: '1.4.0.0'
    })
    expect(deriveWindowsShortVersionMetadata('1.4.302-rc.1')).toEqual({
      shortVersion: '1.4.0',
      shortVersionWindows: '1.4.0.0'
    })
    expect(deriveWindowsShortVersionMetadata('1.5.0')).toEqual({
      shortVersion: '1.5.0',
      shortVersionWindows: '1.5.0.0'
    })
    expect(deriveWindowsShortVersionMetadata('not-a-version')).toEqual({})
  })

  it('keeps full version override in extraMetadata while pinning Windows PE short versions', () => {
    expect(
      buildElectronBuilderExtraMetadata({
        versionOverride: '1.4.302-hourly.1',
        packageVersion: '1.4.214'
      })
    ).toEqual({
      version: '1.4.302-hourly.1',
      shortVersion: '1.4.0',
      shortVersionWindows: '1.4.0.0'
    })
    expect(
      buildElectronBuilderExtraMetadata({
        versionOverride: undefined,
        packageVersion: '1.4.302'
      })
    ).toEqual({
      shortVersion: '1.4.0',
      shortVersionWindows: '1.4.0.0'
    })
  })

  it('scopes Windows-only electron-builder flags away from macOS and Linux builds', () => {
    expect(isWindowsElectronBuilderTarget({ platform: 'win32', argv: ['--dir'], env: {} })).toBe(
      true
    )
    expect(isWindowsElectronBuilderTarget({ platform: 'darwin', argv: ['--win'], env: {} })).toBe(
      true
    )
    expect(isWindowsElectronBuilderTarget({ platform: 'darwin', argv: ['--mac'], env: {} })).toBe(
      false
    )
    expect(isWindowsElectronBuilderTarget({ platform: 'linux', argv: ['--linux'], env: {} })).toBe(
      false
    )
    expect(isWindowsElectronBuilderTarget({ platform: 'win32', argv: ['--linux'], env: {} })).toBe(
      false
    )
    expect(
      isWindowsElectronBuilderTarget({ platform: 'darwin', argv: ['--mac', '--win'], env: {} })
    ).toBe(false)
  })
})

describe('windows-inner-signing-batch', () => {
  let rootDir

  afterEach(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  it('verifies Authenticode-signed PEs against their unsigned source and rejects tampered bytes', () => {
    const unsigned = makeSyntheticUnsignedPe('hello-pe-body', { extraTailBytes: 1 })
    const signed = makeSyntheticSignedPe(unsigned)
    expect(peMatchesUnsignedSource(unsigned, signed)).toBe(true)

    const tamperedBody = Buffer.from(signed)
    tamperedBody[unsigned.length - 1] ^= 0xff
    expect(peMatchesUnsignedSource(unsigned, tamperedBody)).toBe(false)

    const tamperedPad = Buffer.from(signed)
    tamperedPad[unsigned.length] = 0x01
    expect(peMatchesUnsignedSource(unsigned, tamperedPad)).toBe(false)
  })

  it('caches Orca.exe and uninstaller, deduplicates remaining identical PEs, and prunes stale cache entries', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const listOutputDir = join(rootDir, 'lists')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    const x64Orca = makeSyntheticUnsignedPe('x64-orca-binary')
    const arm64Orca = makeSyntheticUnsignedPe('arm64-orca-binary')
    const elevate = makeSyntheticUnsignedPe('shared-elevate-binary')
    const rgX64 = makeSyntheticUnsignedPe('shared-rg-x64', { extraTailBytes: 5 })
    const uninstaller = makeSyntheticUnsignedPe('identical-uninstaller')

    // Pre-populate cache with valid signed Orca.exe (x64+arm64), rg.exe, a tampered elevate.exe, and a stale unused file.
    const x64OrcaCacheFile = `${sha256(x64Orca)}.exe`
    const arm64OrcaCacheFile = `${sha256(arm64Orca)}.exe`
    writeFileSync(join(cacheDir, x64OrcaCacheFile), makeSyntheticSignedPe(x64Orca))
    writeFileSync(join(cacheDir, arm64OrcaCacheFile), makeSyntheticSignedPe(arm64Orca))
    const rgCacheFile = `${sha256(rgX64)}.exe`
    writeFileSync(join(cacheDir, rgCacheFile), makeSyntheticSignedPe(rgX64))
    const elevateCacheFile = `${sha256(elevate)}.exe`
    const badElevate = makeSyntheticSignedPe(elevate)
    badElevate[elevate.length - 2] ^= 0xff
    writeFileSync(join(cacheDir, elevateCacheFile), badElevate)
    writeFileSync(join(cacheDir, 'deadbeef.dll'), 'stale')

    writeStageFile('x64', 'Orca.exe', x64Orca)
    writeStageFile('x64', 'resources/elevate.exe', elevate)
    writeStageFile('x64', 'resources/ripgrep/win32-x64/rg.exe', rgX64)
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\r\nresources\\elevate.exe\r\nresources\\ripgrep\\win32-x64\\rg.exe\r\n'
    )

    writeStageFile('arm64', 'Orca.exe', arm64Orca)
    writeStageFile('arm64', 'resources/elevate.exe', elevate)
    writeStageFile('arm64', 'resources/ripgrep/win32-x64/rg.exe', rgX64)
    writeStageFile('arm64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'arm64', 'inner-signing-list.txt'),
      'Orca.exe\r\nresources\\elevate.exe\r\nresources\\ripgrep\\win32-x64\\rg.exe\r\n'
    )

    const keys = collectInnerSigningCacheKeys({ inputDir })
    expect(keys).toEqual(
      [
        x64OrcaCacheFile,
        arm64OrcaCacheFile,
        elevateCacheFile,
        rgCacheFile,
        `${sha256(uninstaller)}.exe`
      ].sort()
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      listOutputDir,
      cacheDir
    })

    // Orca.exe (x64+arm64) and rg.exe (x64+arm64) hit cache (4); tampered elevate.exe + uninstaller staged once and deduped across arches (2 unique, 2 deduped).
    expect(result.needsSigning).toBe(true)
    expect(result.cachedFiles).toBe(4)
    expect(result.uniqueFiles).toBe(2)
    expect(result.dedupedFiles).toBe(2)

    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'arm64', 'Orca.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'ripgrep', 'win32-x64', 'rg.exe'))).toBe(
      false
    )
    expect(existsSync(join(outputDir, 'x64', 'resources', 'elevate.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'resources', 'elevate.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'uninstaller', 'orca-uninstaller.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'uninstaller', 'orca-uninstaller.exe'))).toBe(false)
    expect(existsSync(join(cacheDir, elevateCacheFile))).toBe(false)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(manifest.needsSigning).toBe(true)
    expect(manifest.entries.x64['Orca.exe']).toEqual({
      source: 'cache',
      cacheFile: x64OrcaCacheFile
    })
    expect(manifest.entries.arm64['Orca.exe']).toEqual({
      source: 'cache',
      cacheFile: arm64OrcaCacheFile
    })
    expect(manifest.entries.x64['resources/ripgrep/win32-x64/rg.exe']).toEqual({
      source: 'cache',
      cacheFile: rgCacheFile
    })
    expect(manifest.entries.arm64['resources/elevate.exe']).toEqual({
      source: 'signed',
      stagedPath: 'x64/resources/elevate.exe',
      cacheFile: elevateCacheFile
    })
    expect(manifest.entries.arm64['uninstaller/orca-uninstaller.exe']).toEqual({
      source: 'signed',
      stagedPath: 'x64/uninstaller/orca-uninstaller.exe',
      cacheFile: `${sha256(uninstaller)}.exe`
    })

    const pruned = pruneSignedPeCache({ manifestPath, cacheDir })
    expect(pruned).toEqual({ removedFiles: 1, keptFiles: 3 })
    expect(existsSync(join(cacheDir, 'deadbeef.dll'))).toBe(false)
    expect(existsSync(join(cacheDir, x64OrcaCacheFile))).toBe(true)
    expect(existsSync(join(cacheDir, arm64OrcaCacheFile))).toBe(true)
    expect(existsSync(join(cacheDir, rgCacheFile))).toBe(true)
  })

  it('skips SignPath inner signing entirely when every PE hits the verified cache', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    const orca = makeSyntheticUnsignedPe('x64-orca-binary-full-hit')
    const smallAddon = makeSyntheticUnsignedPe('small-node')
    const uninstaller = makeSyntheticUnsignedPe('x64-uninstaller')

    writeFileSync(join(cacheDir, `${sha256(orca)}.exe`), makeSyntheticSignedPe(orca))
    writeFileSync(join(cacheDir, `${sha256(smallAddon)}.node`), makeSyntheticSignedPe(smallAddon))
    writeFileSync(join(cacheDir, `${sha256(uninstaller)}.exe`), makeSyntheticSignedPe(uninstaller))

    writeStageFile('x64', 'Orca.exe', orca)
    writeStageFile('x64', 'resources/small.node', smallAddon)
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\nresources\\small.node\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      cacheDir,
      arches: ['x64']
    })

    expect(result.needsSigning).toBe(false)
    expect(result.uniqueFiles).toBe(0)
    expect(result.cachedFiles).toBe(3)
    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'small.node'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'uninstaller', 'orca-uninstaller.exe'))).toBe(false)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(manifest.needsSigning).toBe(false)
    expect(manifest.entries.x64['Orca.exe'].source).toBe('cache')
    expect(manifest.entries.x64['resources/small.node'].source).toBe('cache')
    expect(manifest.entries.x64['uninstaller/orca-uninstaller.exe'].source).toBe('cache')
  })

  it('promotes the smallest cached .node binary when non-.node files need signing and all .node addons hit cache', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    const orca = makeSyntheticUnsignedPe('x64-orca-binary')
    const helper = makeSyntheticUnsignedPe('changed-helper-exe')
    const smallAddon = makeSyntheticUnsignedPe('small-node')
    const bigAddon = makeSyntheticUnsignedPe('a-much-larger-native-node-addon-payload')
    const uninstaller = makeSyntheticUnsignedPe('x64-uninstaller')

    writeFileSync(join(cacheDir, `${sha256(orca)}.exe`), makeSyntheticSignedPe(orca))
    writeFileSync(join(cacheDir, `${sha256(smallAddon)}.node`), makeSyntheticSignedPe(smallAddon))
    writeFileSync(join(cacheDir, `${sha256(bigAddon)}.node`), makeSyntheticSignedPe(bigAddon))
    writeFileSync(join(cacheDir, `${sha256(uninstaller)}.exe`), makeSyntheticSignedPe(uninstaller))

    writeStageFile('x64', 'Orca.exe', orca)
    writeStageFile('x64', 'resources/bin/orca.exe', helper)
    writeStageFile('x64', 'resources/small.node', smallAddon)
    writeStageFile('x64', 'resources/big.node', bigAddon)
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\nresources\\bin\\orca.exe\nresources\\small.node\nresources\\big.node\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      cacheDir,
      arches: ['x64']
    })

    // helper missed cache; small.node is promoted out of cache to satisfy SignPath **/*.node min-matches="1".
    expect(result.needsSigning).toBe(true)
    expect(result.cachedFiles).toBe(3)
    expect(result.uniqueFiles).toBe(2)
    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'bin', 'orca.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'small.node'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'big.node'))).toBe(false)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(manifest.entries.x64['resources/small.node']).toEqual({
      source: 'signed',
      stagedPath: 'x64/resources/small.node',
      cacheFile: `${sha256(smallAddon)}.node`
    })
    expect(manifest.entries.x64['resources/big.node']).toEqual({
      source: 'cache',
      cacheFile: `${sha256(bigAddon)}.node`
    })
  })

  it('promotes the smallest cached .exe (never large Orca.exe) when only .node files miss cache', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    const hugeOrca = makeSyntheticUnsignedPe('x'.repeat(2048))
    const tinyHelper = makeSyntheticUnsignedPe('tiny')
    const changedNode = makeSyntheticUnsignedPe('new-node-addon')
    const uninstaller = makeSyntheticUnsignedPe('uninstaller-medium-size')

    writeFileSync(join(cacheDir, `${sha256(hugeOrca)}.exe`), makeSyntheticSignedPe(hugeOrca))
    writeFileSync(join(cacheDir, `${sha256(tinyHelper)}.exe`), makeSyntheticSignedPe(tinyHelper))
    writeFileSync(join(cacheDir, `${sha256(uninstaller)}.exe`), makeSyntheticSignedPe(uninstaller))

    writeStageFile('x64', 'Orca.exe', hugeOrca)
    writeStageFile('x64', 'resources/elevate.exe', tinyHelper)
    writeStageFile('x64', 'resources/changed.node', changedNode)
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\nresources\\elevate.exe\nresources\\changed.node\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      cacheDir,
      arches: ['x64']
    })

    expect(result.needsSigning).toBe(true)
    expect(result.uniqueFiles).toBe(2)
    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(false)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'elevate.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'changed.node'))).toBe(true)
  })

  it('promotes a cached .exe and .node when only a .dll misses cache', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const files = {
      'Orca.exe': makeSyntheticUnsignedPe('x'.repeat(2048)),
      'resources/elevate.exe': makeSyntheticUnsignedPe('tiny'),
      'resources/addon.node': makeSyntheticUnsignedPe('cached-node-addon'),
      'uninstaller/orca-uninstaller.exe': makeSyntheticUnsignedPe('uninstaller-medium-size')
    }
    for (const [relPath, content] of Object.entries(files)) {
      const ext = relPath.slice(relPath.lastIndexOf('.'))
      writeFileSync(join(cacheDir, `${sha256(content)}${ext}`), makeSyntheticSignedPe(content))
    }
    files['resources/changed.dll'] = makeSyntheticUnsignedPe('new-dll')
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(inputDir, 'x64', 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\nresources\\elevate.exe\nresources\\addon.node\nresources\\changed.dll\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath: join(rootDir, 'inner-signing-manifest.json'),
      cacheDir,
      arches: ['x64']
    })

    expect(result.needsSigning).toBe(true)
    expect(result.uniqueFiles).toBe(3)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'changed.dll'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'elevate.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'addon.node'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(false)
  })

  it('rejects path traversal entries in inner-signing-list.txt', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    mkdirSync(join(inputDir, 'x64', 'signing-stage', 'uninstaller'), { recursive: true })
    writeFileSync(join(inputDir, 'x64', 'signing-stage', 'Orca.exe'), 'x64-orca')
    writeFileSync(
      join(inputDir, 'x64', 'signing-stage', 'uninstaller', 'orca-uninstaller.exe'),
      'x64-uninstaller'
    )
    writeFileSync(join(inputDir, 'x64', 'inner-signing-list.txt'), 'Orca.exe\n..\\escape.exe\n')

    expect(() =>
      combineInnerSigningBatch({
        inputDir,
        outputDir: join(rootDir, 'out'),
        manifestPath: join(rootDir, 'manifest.json'),
        arches: ['x64']
      })
    ).toThrow(/Unsafe signing list path/)
  })

  it('stages x64-bundled win32-arm64 template and ripgrep binaries while excluding standalone arm64 when arches is x64 only', () => {
    expect(parseArchesArg(undefined)).toEqual(['x64', 'arm64'])
    expect(parseArchesArg('x64')).toEqual(['x64'])
    expect(() => parseArchesArg('')).toThrow(/At least one/)
    expect(() => parseArchesArg('ia32')).toThrow(/Unsupported/)

    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-x64-only-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    const x64Files = {
      'Orca.exe': makeSyntheticUnsignedPe('x64-orca'),
      'resources/ripgrep/win32-arm64/rg.exe': makeSyntheticUnsignedPe('x64-bundled-arm64-rg'),
      'resources/orcad-template/targets/win32-arm64/bin/orca.exe': makeSyntheticUnsignedPe(
        'x64-bundled-arm64-orcad-cli'
      ),
      'resources/node_modules/node-pty/build/Release/conpty_console_list.node':
        makeSyntheticUnsignedPe('x64-conpty-node'),
      'uninstaller/orca-uninstaller.exe': makeSyntheticUnsignedPe('x64-uninstaller')
    }
    for (const [relPath, content] of Object.entries(x64Files)) {
      writeStageFile('x64', relPath, content)
    }
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      [
        'Orca.exe',
        'resources\\ripgrep\\win32-arm64\\rg.exe',
        'resources\\orcad-template\\targets\\win32-arm64\\bin\\orca.exe',
        'resources\\node_modules\\node-pty\\build\\Release\\conpty_console_list.node'
      ].join('\n')
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      arches: ['x64']
    })

    expect(result.needsSigning).toBe(true)
    expect(result.uniqueFiles).toBe(5)
    expect(
      existsSync(join(outputDir, 'x64', 'resources', 'ripgrep', 'win32-arm64', 'rg.exe'))
    ).toBe(true)
    expect(
      existsSync(
        join(
          outputDir,
          'x64',
          'resources',
          'orcad-template',
          'targets',
          'win32-arm64',
          'bin',
          'orca.exe'
        )
      )
    ).toBe(true)
    expect(existsSync(join(outputDir, 'arm64'))).toBe(false)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(manifest.arches).toEqual(['x64'])
    expect(Object.keys(manifest.entries)).toEqual(['x64'])

    // Partial-arch manifests skip cache pruning so ARM64-only signed PEs remain in the fallback cache.
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })
    const arm64OnlyCached = join(cacheDir, `${'f'.repeat(64)}.exe`)
    writeFileSync(arm64OnlyCached, 'signed-arm64-orca')
    const pruned = pruneSignedPeCache({ manifestPath, cacheDir })
    expect(pruned).toEqual({ removedFiles: 0, keptFiles: 1, skipped: true })
    expect(existsSync(arm64OnlyCached)).toBe(true)
  })
})
