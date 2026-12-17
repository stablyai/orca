import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkCachedElevateHelpers, summarizeCheck } from '../nsis/replace-cached-nsis-elevate.mjs'
import { resolveArchLayouts, runWindowsSigningPreflight } from './preflight-windows-signing.mjs'
import { combineInnerSigningBatch } from './windows-inner-signing-batch.mjs'

function seedValidWorkspace(
  rootDir,
  { needsSigning = true, includeNodeInStage = true, arches = ['x64', 'arm64'] } = {}
) {
  const cacheDir = join(rootDir, 'pe-cache')
  mkdirSync(cacheDir, { recursive: true })
  const manifestEntries = {}

  for (const [arch, unpackedName, updateManifest, installerName] of [
    ['x64', 'win-unpacked', 'latest.yml', 'orca-windows-setup.exe'],
    ['arm64', 'win-arm64-unpacked', 'latest-arm64.yml', 'orca-windows-setup-arm64.exe']
  ].filter(([arch]) => arches.includes(arch))) {
    const unpacked = join(rootDir, 'dist', unpackedName)
    for (const rel of [
      'Orca.exe',
      'resources/bin/orca.exe',
      'resources/bin/orca-agent-hook.exe',
      'resources/bin/orca-terminal-host.exe',
      'resources/elevate.exe',
      'resources/node_modules/node-pty/build/Release/conpty_console_list.node'
    ]) {
      const full = join(unpacked, ...rel.split('/'))
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, `${arch}-${rel}`)
    }

    // Monolithic NSIS manifests written by electron-builder omit blockMapSize.
    writeFileSync(
      join(rootDir, 'dist', updateManifest),
      `version: 1.4.302\nfiles:\n  - url: ${installerName}\n    sha512: abc123==\n    size: 1000\npath: ${installerName}\nsha512: abc123==\n`
    )

    const listRelPaths = [
      'Orca.exe',
      'resources/bin/orca.exe',
      'resources/bin/orca-agent-hook.exe',
      'resources/bin/orca-terminal-host.exe',
      'resources/elevate.exe',
      'resources/node_modules/node-pty/build/Release/conpty_console_list.node'
    ]
    writeFileSync(join(rootDir, `inner-signing-list-${arch}.txt`), `${listRelPaths.join('\n')}\n`)

    manifestEntries[arch] = {}
    for (const rel of [...listRelPaths, 'uninstaller/orca-uninstaller.exe']) {
      if (needsSigning && rel.endsWith('conpty_console_list.node') && includeNodeInStage) {
        const stagedPath = `${arch}/${rel}`
        const fullStage = join(rootDir, 'combined-inner-stage', ...stagedPath.split('/'))
        mkdirSync(join(fullStage, '..'), { recursive: true })
        writeFileSync(fullStage, 'staged-node')
        manifestEntries[arch][rel] = {
          source: 'signed',
          stagedPath,
          cacheFile: `${'a'.repeat(64)}.node`
        }
      } else if (needsSigning && rel === 'resources/bin/orca.exe') {
        const stagedPath = `${arch}/${rel}`
        const fullStage = join(rootDir, 'combined-inner-stage', ...stagedPath.split('/'))
        mkdirSync(join(fullStage, '..'), { recursive: true })
        writeFileSync(fullStage, 'staged-exe')
        manifestEntries[arch][rel] = {
          source: 'signed',
          stagedPath,
          cacheFile: `${'b'.repeat(64)}.exe`
        }
      } else {
        const cacheFile = `${'c'.repeat(64)}${rel.endsWith('.node') ? '.node' : '.exe'}`
        writeFileSync(join(cacheDir, cacheFile), 'cached-signed')
        manifestEntries[arch][rel] = { source: 'cache', cacheFile }
      }
    }
  }

  writeFileSync(
    join(rootDir, 'inner-signing-manifest.json'),
    JSON.stringify({ version: 2, needsSigning, entries: manifestEntries }, null, 2)
  )

  return { cacheDir }
}

describe('preflight-windows-signing', () => {
  let rootDir

  afterEach(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  it('passes when payload layout, NSIS updater manifests without blockMapSize, and cached/staged entries are complete', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-'))
    const { cacheDir } = seedValidWorkspace(rootDir, { needsSigning: true })
    const result = runWindowsSigningPreflight({
      workspaceDir: rootDir,
      cacheDir,
      checkRepoScripts: false
    })
    expect(result).toEqual({ ok: true, needsSigning: true, errors: [] })
  })

  it('passes when 100% of inner PEs hit cache (empty combined-inner-stage, needsSigning=false)', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-'))
    const { cacheDir } = seedValidWorkspace(rootDir, { needsSigning: false })
    const result = runWindowsSigningPreflight({
      workspaceDir: rootDir,
      cacheDir,
      checkRepoScripts: false
    })
    expect(result).toEqual({ ok: true, needsSigning: false, errors: [] })
  })

  it('rejects bare file-level sha512 and contradictory needsSigning flags before SignPath submission', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-'))
    const { cacheDir } = seedValidWorkspace(rootDir, { needsSigning: true })

    // Corrupt files[0].sha512 to null while keeping top-level sha512 populated.
    writeFileSync(
      join(rootDir, 'dist', 'latest.yml'),
      'version: 1.4.302\nfiles:\n  - url: orca-windows-setup.exe\n    sha512:\n    size: 1000\npath: orca-windows-setup.exe\nsha512: abc123==\n'
    )
    // Flip needsSigning to false even though signed entries exist.
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.needsSigning = false
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

    const result = runWindowsSigningPreflight({
      workspaceDir: rootDir,
      cacheDir,
      checkRepoScripts: false
    })
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('missing a populated sha512'))).toBe(true)
    expect(result.errors.some((e) => e.includes('contradicts manifest entries'))).toBe(true)
  })

  it('fails before SignPath submission when combined-inner-stage has no .node file or cached PE is missing', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-'))
    const { cacheDir } = seedValidWorkspace(rootDir, {
      needsSigning: true,
      includeNodeInStage: false
    })
    rmSync(join(cacheDir, `${'c'.repeat(64)}.exe`))

    const result = runWindowsSigningPreflight({
      workspaceDir: rootDir,
      cacheDir,
      checkRepoScripts: false
    })
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('contains no .node files'))).toBe(true)
    expect(result.errors.some((e) => e.includes('missing from cacheDir'))).toBe(true)
  })

  it('passes in x64-only and arm64-only modes for default-off cuts and off->on recoveries', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-single-'))
    const x64Dir = join(rootDir, 'x64-only')
    const { cacheDir: x64Cache } = seedValidWorkspace(x64Dir, {
      needsSigning: true,
      arches: ['x64']
    })
    expect(
      runWindowsSigningPreflight({
        workspaceDir: x64Dir,
        cacheDir: x64Cache,
        archLayouts: resolveArchLayouts('x64'),
        checkRepoScripts: false
      })
    ).toEqual({ ok: true, needsSigning: true, errors: [] })

    const arm64Dir = join(rootDir, 'arm64-only')
    const { cacheDir: arm64Cache } = seedValidWorkspace(arm64Dir, {
      needsSigning: true,
      arches: ['arm64']
    })
    expect(
      runWindowsSigningPreflight({
        workspaceDir: arm64Dir,
        cacheDir: arm64Cache,
        archLayouts: resolveArchLayouts('arm64'),
        checkRepoScripts: false
      })
    ).toEqual({ ok: true, needsSigning: true, errors: [] })
  })

  it('verifies elevate.exe cache preflight dry-run passes only when authoritative toolset copy exists', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-elevate-check-'))
    const nsisDir = join(rootDir, 'nsis-3.0.4.1')
    mkdirSync(nsisDir, { recursive: true })
    const elevatePath = join(nsisDir, 'elevate.exe')
    writeFileSync(elevatePath, 'elevate-binary')

    const okResult = await checkCachedElevateHelpers({
      cacheDir: rootDir,
      probe: async () => ({ path: elevatePath, error: null })
    })
    expect(summarizeCheck(okResult).exitCode).toBe(0)

    const missingAuthoritative = await checkCachedElevateHelpers({
      cacheDir: rootDir,
      probe: async () => ({ path: join(rootDir, 'missing', 'elevate.exe'), error: null })
    })
    expect(summarizeCheck(missingAuthoritative).exitCode).toBe(1)

    const probeFailed = await checkCachedElevateHelpers({
      cacheDir: rootDir,
      probe: async () => ({ path: null, error: 'toolset download failed' })
    })
    expect(summarizeCheck(probeFailed).exitCode).toBe(1)
  })

  it('passes preflight after combineInnerSigningBatch promotes smallest cached .exe or .node on single-type misses', () => {
    const makePe = (text) => {
      const peOffset = 0x80
      const optOffset = peOffset + 24
      const headerSize = optOffset + 240
      const payload = Buffer.from(text, 'utf8')
      const buf = Buffer.alloc(headerSize + payload.length)
      buf[0] = 0x4d
      buf[1] = 0x5a
      buf.writeUInt32LE(peOffset, 0x3c)
      buf.write('PE\0\0', peOffset, 'ascii')
      buf.writeUInt16LE(0x20b, optOffset)
      buf.writeUInt32LE(16, optOffset + 108)
      payload.copy(buf, headerSize)
      return buf
    }
    const signPe = (unsignedBuf) => {
      const peOffset = unsignedBuf.readUInt32LE(0x3c)
      const optOffset = peOffset + 24
      const padLen = (8 - (unsignedBuf.length % 8)) % 8
      const certBytes = Buffer.from('FAKE_CERT')
      const signed = Buffer.concat([unsignedBuf, Buffer.alloc(padLen), certBytes])
      signed.writeUInt32LE(0x12345678, optOffset + 64)
      signed.writeUInt32LE(unsignedBuf.length + padLen, optOffset + 144)
      signed.writeUInt32LE(certBytes.length, optOffset + 148)
      return signed
    }
    const sha = (buf) => createHash('sha256').update(buf).digest('hex')

    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-preflight-promote-'))
    const runScenario = (name, { missOnly }) => {
      const dir = join(rootDir, name)
      const cacheDir = join(dir, 'pe-cache')
      mkdirSync(cacheDir, { recursive: true })
      const files = {
        'Orca.exe': makePe('orca-'.repeat(200)),
        'resources/bin/orca.exe': makePe('cli'),
        'resources/bin/orca-agent-hook.exe': makePe('hook'),
        'resources/bin/orca-terminal-host.exe': makePe('host'),
        'resources/elevate.exe': makePe('el'),
        'resources/node_modules/node-pty/build/Release/conpty_console_list.node': makePe('node'),
        'uninstaller/orca-uninstaller.exe': makePe('uninstaller')
      }
      for (const [rel, buf] of Object.entries(files)) {
        const unpackedPath = join(dir, 'dist', 'win-unpacked', ...rel.split('/'))
        const stagePath = join(dir, 'inner-in', 'x64', 'signing-stage', ...rel.split('/'))
        mkdirSync(join(unpackedPath, '..'), { recursive: true })
        mkdirSync(join(stagePath, '..'), { recursive: true })
        if (rel !== 'uninstaller/orca-uninstaller.exe') {
          writeFileSync(unpackedPath, buf)
        }
        writeFileSync(stagePath, buf)
        const isMiss =
          (missOnly === 'node' && rel.endsWith('.node')) ||
          (missOnly === 'exe' && rel === 'resources/bin/orca.exe')
        if (!isMiss) {
          const ext = rel.endsWith('.node') ? '.node' : '.exe'
          writeFileSync(join(cacheDir, `${sha(buf)}${ext}`), signPe(buf))
        }
      }
      writeFileSync(
        join(dir, 'dist', 'latest.yml'),
        'version: 1.4.302\nfiles:\n  - url: orca-windows-setup.exe\n    sha512: abc123==\n    size: 1000\npath: orca-windows-setup.exe\nsha512: abc123==\n'
      )
      writeFileSync(
        join(dir, 'inner-in', 'x64', 'inner-signing-list.txt'),
        `${Object.keys(files)
          .filter((r) => r !== 'uninstaller/orca-uninstaller.exe')
          .map((r) => r.replaceAll('/', '\\'))
          .join('\n')}\n`
      )
      combineInnerSigningBatch({
        inputDir: join(dir, 'inner-in'),
        outputDir: join(dir, 'combined-inner-stage'),
        manifestPath: join(dir, 'inner-signing-manifest.json'),
        listOutputDir: dir,
        cacheDir,
        arches: ['x64']
      })
      return runWindowsSigningPreflight({
        workspaceDir: dir,
        cacheDir,
        archLayouts: resolveArchLayouts('x64'),
        checkRepoScripts: false
      })
    }

    expect(runScenario('node-only-miss', { missOnly: 'node' })).toEqual({
      ok: true,
      needsSigning: true,
      errors: []
    })
    expect(runScenario('exe-only-miss', { missOnly: 'exe' })).toEqual({
      ok: true,
      needsSigning: true,
      errors: []
    })
  })
})
