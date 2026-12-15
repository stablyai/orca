import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { createDraftRelease, MAX_RELEASE_BODY_LENGTH } from './create-draft-release.mjs'
import {
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  compareDesktopVersions,
  downloadCarryForwardWindowsArm64Assets,
  formatWindowsArm64CarryForwardReleaseNote,
  parseWindowsUpdateManifest,
  selectCarryForwardCandidateReleases,
  validateBlockmapBuffer,
  validateWindowsArm64ManifestForRelease,
  verifyDraftWindowsArm64Triple,
  verifyLocalWindowsArm64Triple
} from './windows-arm64-carry-forward.mjs'

function makeBlockmap(installerSize, chunkCount = 2) {
  const firstChunk = Math.floor(installerSize / chunkCount)
  const sizes = Array.from({ length: chunkCount - 1 }, () => firstChunk)
  sizes.push(installerSize - firstChunk * (chunkCount - 1))
  const checksums = sizes.map((_, idx) => Buffer.from(`chunk-${idx}`).toString('base64'))
  return gzipSync(
    Buffer.from(
      JSON.stringify({
        version: '2',
        files: [{ name: 'file', offset: 0, checksums, sizes }]
      }),
      'utf8'
    )
  )
}

function makeArm64Triple({
  version,
  exeBytes = Buffer.from(`signed-arm64-installer-${version}`),
  includeBlockMapSize = false
}) {
  const sha512 = createHash('sha512').update(exeBytes).digest('base64')
  const sha256 = createHash('sha256').update(exeBytes).digest('hex')
  const blockmapBytes = makeBlockmap(exeBytes.length)
  const blockmapSha256 = createHash('sha256').update(blockmapBytes).digest('hex')
  const manifestLines = [
    `version: ${version}`,
    'files:',
    `  - url: ${WINDOWS_ARM64_INSTALLER_ASSET}`,
    `    sha512: ${sha512}`,
    `    size: ${exeBytes.length}`,
    ...(includeBlockMapSize ? [`    blockMapSize: ${blockmapBytes.length}`] : []),
    `path: ${WINDOWS_ARM64_INSTALLER_ASSET}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-10T05:30:18.562Z'"
  ]
  const manifestBytes = Buffer.from(`${manifestLines.join('\n')}\n`, 'utf8')
  const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex')
  return {
    version,
    sha512,
    exeBytes,
    exeSha256: sha256,
    blockmapBytes,
    blockmapSha256,
    manifestBytes,
    manifestSha256,
    manifestText: manifestBytes.toString('utf8')
  }
}

function makeMockResponse(body, { status = 200, isJson = false } = {}) {
  const buf = isJson ? Buffer.from(JSON.stringify(body), 'utf8') : Buffer.from(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    async json() {
      return JSON.parse(buf.toString('utf8'))
    },
    async text() {
      return buf.toString('utf8')
    },
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    }
  }
}

describe('windows-arm64-carry-forward', () => {
  let rootDir

  afterEach(() => {
    if (rootDir) {
      rmSync(rootDir, { recursive: true, force: true })
      rootDir = undefined
    }
  })

  it('compares desktop versions across stable, RC, and suffixed RCs', () => {
    expect(compareDesktopVersions('v1.4.304', 'v1.4.305')).toBeLessThan(0)
    expect(compareDesktopVersions('v1.4.305-rc.0', 'v1.4.305')).toBeLessThan(0)
    expect(compareDesktopVersions('v1.4.305-rc.0', 'v1.4.305-rc.0.perf')).toBeLessThan(0)
    expect(compareDesktopVersions('v1.4.305-rc.0.perf', 'v1.4.305-rc.1')).toBeLessThan(0)
    expect(compareDesktopVersions('v1.4.305', '1.4.305')).toBe(0)
  })

  it('selects only published stable prior releases for stable targets and allows RCs for RC targets', () => {
    const makeRelease = (tag, { draft = false, prerelease = false, complete = true } = {}) => ({
      tag_name: tag,
      draft,
      prerelease,
      assets: complete
        ? [
            { id: 1, name: WINDOWS_ARM64_INSTALLER_ASSET, size: 100, state: 'uploaded' },
            { id: 2, name: WINDOWS_ARM64_BLOCKMAP_ASSET, size: 20, state: 'uploaded' },
            { id: 3, name: WINDOWS_ARM64_MANIFEST_ASSET, size: 50, state: 'uploaded' }
          ]
        : [{ id: 1, name: WINDOWS_ARM64_INSTALLER_ASSET, size: 100, state: 'uploaded' }]
    })

    const releases = [
      makeRelease('v1.4.306', { draft: true }),
      makeRelease('v1.4.305-rc.1', { prerelease: true }),
      makeRelease('v1.4.305-rc.0.perf', { prerelease: true }),
      makeRelease('v1.4.304', { prerelease: false }),
      makeRelease('v1.4.303', { prerelease: false, complete: false }),
      makeRelease('v1.4.302', { prerelease: false }),
      makeRelease('mobile-v0.1.0', { prerelease: true })
    ]

    expect(
      selectCarryForwardCandidateReleases(releases, 'v1.4.305').map((c) => c.release.tag_name)
    ).toEqual(['v1.4.304', 'v1.4.302'])

    expect(
      selectCarryForwardCandidateReleases(releases, 'v1.4.305-rc.2').map((c) => c.release.tag_name)
    ).toEqual(['v1.4.305-rc.1', 'v1.4.304', 'v1.4.302'])
  })

  it('validates manifest, exe sha512, and blockmap round-trip and rejects tampered or mismatched triples', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'topo-arm64-triple-'))
    const triple = makeArm64Triple({ version: '1.4.304', includeBlockMapSize: true })
    writeFileSync(join(rootDir, WINDOWS_ARM64_MANIFEST_ASSET), triple.manifestBytes)
    writeFileSync(join(rootDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET), triple.manifestBytes)
    writeFileSync(join(rootDir, WINDOWS_ARM64_INSTALLER_ASSET), triple.exeBytes)
    writeFileSync(join(rootDir, WINDOWS_ARM64_BLOCKMAP_ASSET), triple.blockmapBytes)

    const parsed = parseWindowsUpdateManifest(triple.manifestText)
    expect(parsed.version).toBe('1.4.304')
    expect(parsed.files[0].blockMapSize).toBe(triple.blockmapBytes.length)

    // Carried forward onto newer stable v1.4.306 is accepted when requireFresh=false.
    const verified = await verifyLocalWindowsArm64Triple({
      dir: rootDir,
      targetTag: 'v1.4.306',
      requireFresh: false
    })
    expect(verified).toMatchObject({
      version: '1.4.304',
      carriedForward: true,
      sha512: triple.sha512,
      size: triple.exeBytes.length,
      chunkCount: 2
    })

    // Rejects mismatched stable-arm64.yml vs latest-arm64.yml (even when missing bridge is allowed).
    writeFileSync(
      join(rootDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET),
      Buffer.concat([triple.manifestBytes, Buffer.from('\n')])
    )
    await expect(
      verifyLocalWindowsArm64Triple({ dir: rootDir, targetTag: 'v1.4.306' })
    ).rejects.toThrow(/byte-identical/)
    await expect(
      verifyLocalWindowsArm64Triple({
        dir: rootDir,
        targetTag: 'v1.4.306',
        requireBridgeManifest: false
      })
    ).rejects.toThrow(/byte-identical/)
    // Historical pre-bridge backfill succeeds only when requireBridgeManifest=false and stable-arm64.yml is absent.
    rmSync(join(rootDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET))
    await expect(
      verifyLocalWindowsArm64Triple({ dir: rootDir, targetTag: 'v1.4.306' })
    ).rejects.toThrow(/Missing Windows ARM64 file stable-arm64\.yml/)
    await expect(
      verifyLocalWindowsArm64Triple({
        dir: rootDir,
        targetTag: 'v1.4.306',
        requireBridgeManifest: false
      })
    ).resolves.toMatchObject({ version: '1.4.304', carriedForward: true })
    writeFileSync(join(rootDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET), triple.manifestBytes)

    // Fresh release mode rejects older carried-forward version.
    await expect(
      verifyLocalWindowsArm64Triple({ dir: rootDir, targetTag: 'v1.4.306', requireFresh: true })
    ).rejects.toThrow(/does not match v1\.4\.306/)

    // Rejects prerelease ARM64 manifest on a stable release.
    const rcTriple = makeArm64Triple({ version: '1.4.305-rc.0' })
    expect(() =>
      validateWindowsArm64ManifestForRelease({
        manifestText: rcTriple.manifestText,
        targetTag: 'v1.4.305',
        exeSize: rcTriple.exeBytes.length,
        blockmapSize: rcTriple.blockmapBytes.length
      })
    ).toThrow(/cannot ship prerelease Windows ARM64/)

    // Rejects manifest newer than target release.
    expect(() =>
      validateWindowsArm64ManifestForRelease({
        manifestText: triple.manifestText,
        targetTag: 'v1.4.303',
        exeSize: triple.exeBytes.length,
        blockmapSize: triple.blockmapBytes.length
      })
    ).toThrow(/newer than release v1\.4\.303/)

    // Rejects tampered exe bytes (same size, wrong sha512).
    const tamperedExe = Buffer.from(triple.exeBytes)
    tamperedExe[0] ^= 0xff
    writeFileSync(join(rootDir, WINDOWS_ARM64_INSTALLER_ASSET), tamperedExe)
    await expect(
      verifyLocalWindowsArm64Triple({ dir: rootDir, targetTag: 'v1.4.306' })
    ).rejects.toThrow(/sha512/)

    // Restore exe, tamper blockmap chunk total or non-zero offset.
    writeFileSync(join(rootDir, WINDOWS_ARM64_INSTALLER_ASSET), triple.exeBytes)
    const wrongBlockmap = makeBlockmap(triple.exeBytes.length + 1)
    expect(() => validateBlockmapBuffer(wrongBlockmap, triple.exeBytes.length)).toThrow(/covers/)
    const gappedBlockmap = gzipSync(
      Buffer.from(
        JSON.stringify({
          version: '2',
          files: [
            {
              name: 'file',
              offset: triple.exeBytes.length - 1,
              checksums: [Buffer.from('last-byte').toString('base64')],
              sizes: [1]
            }
          ]
        }),
        'utf8'
      )
    )
    expect(() => validateBlockmapBuffer(gappedBlockmap, triple.exeBytes.length)).toThrow(/offset 0/)
  })

  it('carries forward byte-identical files and keeps the true ARM64 version across chained ARM64-off releases', async () => {
    rootDir = mkdtempSync(join(tmpdir(), 'topo-arm64-download-'))
    // v1.4.305 already carried forward 1.4.304; v1.4.306 carries forward from v1.4.305 and preserves version 1.4.304.
    const triple = makeArm64Triple({ version: '1.4.304' })
    const assetBodies = new Map([
      [101, triple.exeBytes],
      [102, triple.blockmapBytes],
      [103, triple.manifestBytes]
    ])
    const releases = [
      {
        tag_name: 'v1.4.305',
        draft: false,
        prerelease: false,
        assets: [
          {
            id: 101,
            name: WINDOWS_ARM64_INSTALLER_ASSET,
            size: triple.exeBytes.length,
            digest: `sha256:${triple.exeSha256}`,
            state: 'uploaded'
          },
          {
            id: 102,
            name: WINDOWS_ARM64_BLOCKMAP_ASSET,
            size: triple.blockmapBytes.length,
            digest: `sha256:${triple.blockmapSha256}`,
            state: 'uploaded'
          },
          {
            id: 103,
            name: WINDOWS_ARM64_MANIFEST_ASSET,
            size: triple.manifestBytes.length,
            digest: `sha256:${triple.manifestSha256}`,
            state: 'uploaded'
          }
        ]
      }
    ]
    const fetchImpl = async (url) => {
      if (url.includes('/releases?')) {
        return makeMockResponse(releases, { isJson: true })
      }
      const match = /\/releases\/assets\/(\d+)$/.exec(url)
      if (match && assetBodies.has(Number(match[1]))) {
        return makeMockResponse(assetBodies.get(Number(match[1])))
      }
      return makeMockResponse('not found', { status: 404 })
    }

    const result = await downloadCarryForwardWindowsArm64Assets({
      repo: 'brandonhsz/Topoductor',
      targetTag: 'v1.4.306',
      destDir: rootDir,
      token: 'test-token',
      fetchImpl
    })

    expect(result).toMatchObject({
      sourceTag: 'v1.4.305',
      version: '1.4.304',
      sha512: triple.sha512,
      size: triple.exeBytes.length
    })
    expect(readFileSync(join(rootDir, WINDOWS_ARM64_INSTALLER_ASSET))).toEqual(triple.exeBytes)
    expect(readFileSync(join(rootDir, WINDOWS_ARM64_BLOCKMAP_ASSET))).toEqual(triple.blockmapBytes)
    expect(readFileSync(join(rootDir, WINDOWS_ARM64_MANIFEST_ASSET))).toEqual(triple.manifestBytes)
    // Carrying forward from a pre-bridge source release synthesizes byte-identical stable-arm64.yml.
    expect(readFileSync(join(rootDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET))).toEqual(
      triple.manifestBytes
    )
  })

  const makeArm64AssetList = (triple, baseId, { includeBridge = true } = {}) => [
    {
      id: baseId,
      name: WINDOWS_ARM64_INSTALLER_ASSET,
      size: triple.exeBytes.length,
      state: 'uploaded'
    },
    {
      id: baseId + 1,
      name: WINDOWS_ARM64_BLOCKMAP_ASSET,
      size: triple.blockmapBytes.length,
      state: 'uploaded'
    },
    {
      id: baseId + 2,
      name: WINDOWS_ARM64_MANIFEST_ASSET,
      size: triple.manifestBytes.length,
      state: 'uploaded'
    },
    ...(includeBridge
      ? [
          {
            id: baseId + 3,
            name: WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
            size: triple.manifestBytes.length,
            state: 'uploaded'
          }
        ]
      : [])
  ]

  const matchCommonDraftUrls = (url, { commitSha, sourceSha, tagObjectSha, notesBody }) => {
    if (url.endsWith('/git/ref/tags/v1.4.306')) {
      return makeMockResponse(
        { ref: 'refs/tags/v1.4.306', object: { type: 'tag', sha: tagObjectSha } },
        { isJson: true }
      )
    }
    if (url.endsWith(`/git/tags/${tagObjectSha}`)) {
      return makeMockResponse(
        { sha: tagObjectSha, object: { type: 'commit', sha: commitSha } },
        { isJson: true }
      )
    }
    if (url.endsWith(`/git/commits/${commitSha}`)) {
      return makeMockResponse({ sha: commitSha, parents: [{ sha: sourceSha }] }, { isJson: true })
    }
    if (url.endsWith('/repos/brandonhsz/Topoductor')) {
      return makeMockResponse({ default_branch: 'main' }, { isJson: true })
    }
    if (url.endsWith('/releases/generate-notes')) {
      return makeMockResponse({ name: 'v1.4.306', body: notesBody }, { isJson: true })
    }
    return null
  }

  it('prepends the Windows ARM64 carry-forward note in createDraftRelease when off and omits it when on', async () => {
    const triple = makeArm64Triple({ version: '1.4.304' })
    const commitSha = 'a'.repeat(40)
    const sourceSha = 'b'.repeat(40)
    const tagObjectSha = 'c'.repeat(40)
    const createdBodies = []
    let createdRelease = null

    const fetchImpl = async (url, options = {}) => {
      const common = matchCommonDraftUrls(url, {
        commitSha,
        sourceSha,
        tagObjectSha,
        notesBody: `## What's Changed\n${'x'.repeat(MAX_RELEASE_BODY_LENGTH)}`
      })
      if (common) {
        return common
      }
      if (url.endsWith('/releases?per_page=100&page=1')) {
        return makeMockResponse(
          [
            {
              id: 50,
              tag_name: 'v1.4.305',
              draft: false,
              prerelease: false,
              assets: makeArm64AssetList(triple, 201)
            }
          ],
          { isJson: true }
        )
      }
      if (url.endsWith('/releases/assets/203') || url.endsWith('/releases/assets/204')) {
        return makeMockResponse(triple.manifestBytes)
      }
      if (url.endsWith('/releases') && options.method === 'POST') {
        const parsed = JSON.parse(options.body)
        createdBodies.push(parsed.body)
        createdRelease = { id: 99, tag_name: 'v1.4.306', draft: true, body: parsed.body }
        return makeMockResponse(createdRelease, { isJson: true })
      }
      if (url.endsWith('/releases')) {
        return makeMockResponse([createdRelease], { isJson: true })
      }
      throw new Error(`Unexpected fetch URL: ${String(url)}`)
    }

    const baseArgs = {
      repo: 'brandonhsz/Topoductor',
      tag: 'v1.4.306',
      token: 'test-token',
      targetCommitish: commitSha,
      sourceSha,
      fetchImpl,
      log: () => {}
    }
    const offResult = await createDraftRelease({ ...baseArgs, releaseWindowsArm64: false })
    expect(offResult.windowsArm64CarryForward).toEqual({
      sourceTag: 'v1.4.305',
      version: '1.4.304'
    })
    expect(createdBodies[0].startsWith(formatWindowsArm64CarryForwardReleaseNote('1.4.304'))).toBe(
      true
    )
    expect(createdBodies[0].length).toBeLessThanOrEqual(MAX_RELEASE_BODY_LENGTH)

    const onResult = await createDraftRelease({ ...baseArgs, releaseWindowsArm64: true })
    expect(onResult.windowsArm64CarryForward).toBeNull()
    expect(createdBodies[1]).not.toContain('Windows ARM64 stays on version')
  })

  it('preserves fresh ARM64 release notes during on->off recovery and validates full draft ARM64 triples', async () => {
    const freshTriple = makeArm64Triple({ version: '1.4.306' })
    const olderTriple = makeArm64Triple({ version: '1.4.304' })
    const commitSha = 'a'.repeat(40)
    const sourceSha = 'b'.repeat(40)
    const tagObjectSha = 'c'.repeat(40)
    const patchedBodies = []

    const runRecoveryWithDraftTriple = (
      draftTriple,
      {
        manifestStatus = 200,
        failManifestAttempts = 0,
        exeBytes = draftTriple.exeBytes,
        blockmapBytes = draftTriple.blockmapBytes,
        includeBridge = true,
        bridgeManifestBytes = draftTriple.manifestBytes
      } = {}
    ) => {
      let manifestFetches = 0
      const draftRelease = {
        id: 99,
        tag_name: 'v1.4.306',
        draft: true,
        prerelease: false,
        body: 'old body',
        assets: makeArm64AssetList(draftTriple, 301, { includeBridge })
      }
      const fetchImpl = async (url, options = {}) => {
        const common = matchCommonDraftUrls(url, {
          commitSha,
          sourceSha,
          tagObjectSha,
          notesBody: "## What's Changed\n* fix"
        })
        if (common) {
          return common
        }
        if (url.endsWith('/releases?per_page=100&page=1') || url.endsWith('/releases')) {
          return makeMockResponse([draftRelease], { isJson: true })
        }
        if (url.endsWith('/releases/assets/301')) {
          return makeMockResponse(exeBytes)
        }
        if (url.endsWith('/releases/assets/302')) {
          return makeMockResponse(blockmapBytes)
        }
        if (url.endsWith('/releases/assets/303')) {
          manifestFetches += 1
          if (manifestFetches <= failManifestAttempts) {
            return makeMockResponse('service unavailable', { status: 503 })
          }
          return manifestStatus === 200
            ? makeMockResponse(draftTriple.manifestBytes)
            : makeMockResponse('service unavailable', { status: manifestStatus })
        }
        if (url.endsWith('/releases/assets/304')) {
          return makeMockResponse(bridgeManifestBytes)
        }
        if (url.endsWith('/releases/99') && options.method === 'PATCH') {
          const parsed = JSON.parse(options.body)
          patchedBodies.push(parsed.body)
          return makeMockResponse({ ...draftRelease, body: parsed.body }, { isJson: true })
        }
        if (url.endsWith('/releases/99')) {
          return makeMockResponse(draftRelease, { isJson: true })
        }
        throw new Error(`Unexpected fetch URL: ${String(url)}`)
      }
      return {
        fetchImpl,
        getManifestFetches: () => manifestFetches,
        create: () =>
          createDraftRelease({
            repo: 'brandonhsz/Topoductor',
            tag: 'v1.4.306',
            token: 'test-token',
            targetCommitish: commitSha,
            sourceSha,
            releaseWindowsArm64: false,
            sleep: async () => {},
            fetchImpl,
            log: () => {}
          })
      }
    }

    const freshResult = await runRecoveryWithDraftTriple(freshTriple).create()
    expect(freshResult.windowsArm64CarryForward).toBeNull()
    expect(patchedBodies[0]).not.toContain('Windows ARM64 stays on version')

    const carriedResult = await runRecoveryWithDraftTriple(olderTriple).create()
    expect(carriedResult.windowsArm64CarryForward).toEqual({ sourceTag: '', version: '1.4.304' })
    expect(patchedBodies[1].startsWith(formatWindowsArm64CarryForwardReleaseNote('1.4.304'))).toBe(
      true
    )

    const transientRun = runRecoveryWithDraftTriple(freshTriple, { failManifestAttempts: 2 })
    expect((await transientRun.create()).windowsArm64CarryForward).toBeNull()
    expect(transientRun.getManifestFetches()).toBe(3)

    const wrongExe = Buffer.from(freshTriple.exeBytes)
    wrongExe[0] ^= 0xff
    const verify = (triple, opts) =>
      verifyDraftWindowsArm64Triple({
        repo: 'brandonhsz/Topoductor',
        targetTag: 'v1.4.306',
        token: 'test-token',
        fetchImpl: runRecoveryWithDraftTriple(triple, opts).fetchImpl
      })
    expect(await verify(freshTriple, { exeBytes: wrongExe })).toMatchObject({
      valid: false,
      reason: expect.stringMatching(/sha512/)
    })
    expect(
      await verify(freshTriple, { blockmapBytes: makeBlockmap(freshTriple.exeBytes.length + 1) })
    ).toMatchObject({ valid: false, reason: expect.stringMatching(/blockmap covers/i) })
    expect(await verify(olderTriple)).toMatchObject({
      valid: true,
      version: '1.4.304',
      carriedForward: true
    })
    // Valid fresh triple with missing or mismatched stable-arm64.yml stays valid so toggle-off recovery
    // re-materializes stable-arm64.yml instead of overwriting the fresh signed ARM64 installer.
    expect(await verify(freshTriple, { includeBridge: false })).toMatchObject({
      valid: true,
      version: '1.4.306',
      carriedForward: false,
      bridgeManifestNeedsRepair: true,
      missingBridgeManifest: true,
      mismatchedBridgeManifest: false,
      manifestBytes: freshTriple.manifestBytes
    })
    const repairableMissingResult = await runRecoveryWithDraftTriple(freshTriple, {
      includeBridge: false
    }).create()
    expect(repairableMissingResult.windowsArm64CarryForward).toBeNull()

    expect(
      await verify(freshTriple, {
        bridgeManifestBytes: Buffer.concat([freshTriple.manifestBytes, Buffer.from('\n')])
      })
    ).toMatchObject({
      valid: true,
      version: '1.4.306',
      carriedForward: false,
      bridgeManifestNeedsRepair: true,
      missingBridgeManifest: false,
      mismatchedBridgeManifest: true,
      manifestBytes: freshTriple.manifestBytes
    })
    const repairableMismatchResult = await runRecoveryWithDraftTriple(freshTriple, {
      bridgeManifestBytes: Buffer.concat([freshTriple.manifestBytes, Buffer.from('\n')])
    }).create()
    expect(repairableMismatchResult.windowsArm64CarryForward).toBeNull()
    const persistent503 = runRecoveryWithDraftTriple(freshTriple, { manifestStatus: 503 })
    await expect(persistent503.create()).rejects.toThrow(/GitHub request failed 503/)
    expect(persistent503.getManifestFetches()).toBe(3)
  })
<<<<<<< HEAD

  it('accepts a valid carried-forward ARM64 triple in verifyRequiredReleaseAssets and rejects mismatches', async () => {
    const tag = 'v1.4.306'
    const triple = makeArm64Triple({ version: '1.4.304' })
    const requiredNames = getRequiredReleaseAssetNames(tag)

    const buildMockFetch = ({
      overrideArm64Exe,
      overrideArm64Blockmap,
      overrideArm64Manifest
    } = {}) => {
      const assets = []
      const bodies = new Map()
      let nextId = 1
      for (const name of requiredNames) {
        const id = nextId++
        let body = Buffer.from(`dummy-${name}`)
        if (name === 'latest-mac.yml') {
          body = Buffer.from('version: 1.4.306\nminimumSystemVersion: 13.0.0\n')
        } else if (
          name === 'latest.yml' ||
          name === 'latest-linux.yml' ||
          name === 'latest-linux-arm64.yml'
        ) {
          body = Buffer.from('version: 1.4.306\n')
        } else if (name === WINDOWS_ARM64_MANIFEST_ASSET) {
          body = overrideArm64Manifest ?? triple.manifestBytes
        } else if (name === WINDOWS_ARM64_INSTALLER_ASSET) {
          body = overrideArm64Exe ?? triple.exeBytes
        } else if (name === WINDOWS_ARM64_BLOCKMAP_ASSET) {
          body = overrideArm64Blockmap ?? triple.blockmapBytes
        }
        bodies.set(id, body)
        assets.push({ id, name, size: body.length, state: 'uploaded' })
      }
      return async (url) => {
        if (url.includes('/releases?')) {
          return makeMockResponse([{ tag_name: tag, draft: true, prerelease: false, assets }], {
            isJson: true
          })
        }
        const match = /\/releases\/assets\/(\d+)$/.exec(url)
        if (match && bodies.has(Number(match[1]))) {
          return makeMockResponse(bodies.get(Number(match[1])))
        }
        return makeMockResponse('not found', { status: 404 })
      }
    }

    const okResult = await verifyRequiredReleaseAssets({
      repo: 'brandonhsz/Topoductor',
      tag,
      token: 'test-token',
      requireFreshWindowsArm64: false,
      fetchImpl: buildMockFetch()
    })
    expect(okResult.windowsArm64).toEqual({
      version: '1.4.304',
      carriedForward: true,
      sha512: triple.sha512,
      size: triple.exeBytes.length
    })

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'brandonhsz/Topoductor',
        tag,
        token: 'test-token',
        requireFreshWindowsArm64: true,
        fetchImpl: buildMockFetch()
      })
    ).rejects.toThrow(/does not match v1\.4\.306/)

    const wrongExe = Buffer.from(triple.exeBytes)
    wrongExe[0] ^= 0xff
    await expect(
      verifyRequiredReleaseAssets({
        repo: 'brandonhsz/Topoductor',
        tag,
        token: 'test-token',
        requireFreshWindowsArm64: false,
        fetchImpl: buildMockFetch({ overrideArm64Exe: wrongExe })
      })
    ).rejects.toThrow(/sha512/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'brandonhsz/Topoductor',
        tag,
        token: 'test-token',
        requireFreshWindowsArm64: false,
        fetchImpl: buildMockFetch({
          overrideArm64Blockmap: makeBlockmap(triple.exeBytes.length + 7)
        })
      })
    ).rejects.toThrow(/covers/)
  })
=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
})
