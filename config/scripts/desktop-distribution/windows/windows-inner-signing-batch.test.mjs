import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  combineInnerSigningBatch,
  peMatchesUnsignedSource,
  pruneSignedPeCache
} from './windows-inner-signing-batch.mjs'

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

  it('reuses verified cached PEs, deduplicates remaining identical PEs, and prunes stale cache entries', () => {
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

    // Pre-populate cache with a valid signed rg.exe, a tampered elevate.exe, and a stale unused file.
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

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      listOutputDir,
      cacheDir
    })

    // rg.exe hit cache for both x64 and arm64; tampered elevate.exe was deleted & staged once (deduped for arm64).
    expect(result.cachedFiles).toBe(2)
    expect(result.uniqueFiles).toBe(5)
    expect(result.dedupedFiles).toBe(1)

    expect(existsSync(join(outputDir, 'x64', 'resources', 'ripgrep', 'win32-x64', 'rg.exe'))).toBe(
      false
    )
    expect(existsSync(join(outputDir, 'x64', 'resources', 'elevate.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'resources', 'elevate.exe'))).toBe(false)
    expect(existsSync(join(cacheDir, elevateCacheFile))).toBe(false)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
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
      stagedPath: 'arm64/uninstaller/orca-uninstaller.exe',
      cacheFile: null
    })

    const pruned = pruneSignedPeCache({ manifestPath, cacheDir })
    expect(pruned).toEqual({ removedFiles: 1, keptFiles: 1 })
    expect(existsSync(join(cacheDir, 'deadbeef.dll'))).toBe(false)
    expect(existsSync(join(cacheDir, rgCacheFile))).toBe(true)
  })

  it('always stages at least one .node binary when all .node addons hit the cache', () => {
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
    const smallAddon = makeSyntheticUnsignedPe('small-node')
    const bigAddon = makeSyntheticUnsignedPe('a-much-larger-native-node-addon-payload')
    const uninstaller = makeSyntheticUnsignedPe('x64-uninstaller')

    writeFileSync(join(cacheDir, `${sha256(smallAddon)}.node`), makeSyntheticSignedPe(smallAddon))
    writeFileSync(join(cacheDir, `${sha256(bigAddon)}.node`), makeSyntheticSignedPe(bigAddon))

    writeStageFile('x64', 'Orca.exe', orca)
    writeStageFile('x64', 'resources/small.node', smallAddon)
    writeStageFile('x64', 'resources/big.node', bigAddon)
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', uninstaller)
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\nresources\\small.node\nresources\\big.node\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      cacheDir,
      arches: ['x64']
    })

    // small.node is promoted out of cache to satisfy SignPath windows-inner-binaries-zip **/*.node min-matches="1".
    expect(result.cachedFiles).toBe(1)
    expect(result.uniqueFiles).toBe(3)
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

  it('fast-path stages per-arch exempted executables without consulting cache or deduplicating', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const cacheDir = join(rootDir, 'pe-cache')
    mkdirSync(cacheDir, { recursive: true })

    const identicalOrca = makeSyntheticUnsignedPe('identical-orca')
    const identicalUninstaller = makeSyntheticUnsignedPe('identical-uninstaller')
    // Even if a signed cache entry exists for the same hash, per-arch exempted files bypass cache.
    const orcaCachePath = join(cacheDir, `${sha256(identicalOrca)}.exe`)
    writeFileSync(orcaCachePath, makeSyntheticSignedPe(identicalOrca))

    for (const arch of ['x64', 'arm64']) {
      mkdirSync(join(inputDir, arch, 'signing-stage', 'uninstaller'), { recursive: true })
      writeFileSync(join(inputDir, arch, 'signing-stage', 'Orca.exe'), identicalOrca)
      writeFileSync(
        join(inputDir, arch, 'signing-stage', 'uninstaller', 'orca-uninstaller.exe'),
        identicalUninstaller
      )
      writeFileSync(join(inputDir, arch, 'inner-signing-list.txt'), 'Orca.exe\n')
    }

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      cacheDir
    })
    expect(result).toEqual({
      uniqueFiles: 4,
      dedupedFiles: 0,
      dedupedBytes: 0,
      cachedFiles: 0,
      cachedBytes: 0
    })
    expect(existsSync(orcaCachePath)).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'Orca.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'uninstaller', 'orca-uninstaller.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'uninstaller', 'orca-uninstaller.exe'))).toBe(true)
  })
})
