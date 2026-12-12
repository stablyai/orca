import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  getRequiredReleaseAssetNames,
  verifyRequiredReleaseAssets
} from './verify-release-required-assets.mjs'
import {
  WINDOWS_ARM64_BLOCKMAP_ASSET,
  WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_ARM64_INSTALLER_ASSET,
  WINDOWS_ARM64_MANIFEST_ASSET,
  WINDOWS_X64_BRIDGE_MANIFEST_ASSET,
  WINDOWS_X64_MANIFEST_ASSET,
  downloadCarryForwardWindowsArm64Assets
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

function makeArm64Triple(version) {
  const exeBytes = Buffer.from(`signed-arm64-installer-${version}`)
  const sha512 = createHash('sha512').update(exeBytes).digest('base64')
  const blockmapBytes = makeBlockmap(exeBytes.length)
  const manifestLines = [
    `version: ${version}`,
    'files:',
    `  - url: ${WINDOWS_ARM64_INSTALLER_ASSET}`,
    `    sha512: ${sha512}`,
    `    size: ${exeBytes.length}`,
    `path: ${WINDOWS_ARM64_INSTALLER_ASSET}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-10T05:30:18.562Z'"
  ]
  const manifestBytes = Buffer.from(`${manifestLines.join('\n')}\n`, 'utf8')
  return { sha512, exeBytes, blockmapBytes, manifestBytes }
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
    async arrayBuffer() {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    }
  }
}

describe('verify-release-required-assets', () => {
  it('requires byte-identical stable*.yml bridge manifests and verifies carried-forward Windows ARM64 triples', async () => {
    const tag = 'v1.4.306'
    const triple = makeArm64Triple('1.4.304')
    const requiredNames = getRequiredReleaseAssetNames(tag)

    expect(requiredNames).toContain(WINDOWS_X64_BRIDGE_MANIFEST_ASSET)
    expect(requiredNames).toContain(WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET)

    const buildMockFetch = ({
      overrideArm64Exe,
      overrideArm64Blockmap,
      overrideArm64Manifest,
      overrideArm64BridgeManifest,
      overrideX64BridgeManifest,
      omitAssets = []
    } = {}) => {
      const assets = []
      const bodies = new Map()
      let nextId = 1
      for (const name of requiredNames) {
        if (omitAssets.includes(name)) {
          continue
        }
        const id = nextId++
        let body = Buffer.from(`dummy-${name}`)
        if (name === 'latest-mac.yml') {
          body = Buffer.from('version: 1.4.306\nminimumSystemVersion: 13.0.0\n')
        } else if (
          name === WINDOWS_X64_MANIFEST_ASSET ||
          name === 'latest-linux.yml' ||
          name === 'latest-linux-arm64.yml'
        ) {
          body = Buffer.from('version: 1.4.306\n')
        } else if (name === WINDOWS_X64_BRIDGE_MANIFEST_ASSET) {
          body = overrideX64BridgeManifest ?? Buffer.from('version: 1.4.306\n')
        } else if (name === WINDOWS_ARM64_MANIFEST_ASSET) {
          body = overrideArm64Manifest ?? triple.manifestBytes
        } else if (name === WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET) {
          body = overrideArm64BridgeManifest ?? triple.manifestBytes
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
      repo: 'stablyai/orca',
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
        repo: 'stablyai/orca',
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
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        requireFreshWindowsArm64: false,
        fetchImpl: buildMockFetch({ overrideArm64Exe: wrongExe })
      })
    ).rejects.toThrow(/sha512/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        requireFreshWindowsArm64: false,
        fetchImpl: buildMockFetch({
          overrideArm64Blockmap: makeBlockmap(triple.exeBytes.length + 7)
        })
      })
    ).rejects.toThrow(/covers/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        fetchImpl: buildMockFetch({ omitAssets: [WINDOWS_X64_BRIDGE_MANIFEST_ASSET] })
      })
    ).rejects.toThrow(/Missing:.*stable\.yml/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        fetchImpl: buildMockFetch({ omitAssets: [WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET] })
      })
    ).rejects.toThrow(/Missing:.*stable-arm64\.yml/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        fetchImpl: buildMockFetch({
          overrideX64BridgeManifest: Buffer.from('version: 1.4.306\n\n')
        })
      })
    ).rejects.toThrow(/stable\.yml is not byte-identical to latest\.yml/)

    await expect(
      verifyRequiredReleaseAssets({
        repo: 'stablyai/orca',
        tag,
        token: 'test-token',
        fetchImpl: buildMockFetch({
          overrideArm64BridgeManifest: Buffer.concat([triple.manifestBytes, Buffer.from('\n')])
        })
      })
    ).rejects.toThrow(/stable-arm64\.yml is not byte-identical to latest-arm64\.yml/)
  })

  it('skips a bridge carry-forward candidate with mismatched stable-arm64.yml in favor of an earlier valid release', async () => {
    const triple = makeArm64Triple('1.4.304')
    const outDir = mkdtempSync(join(tmpdir(), 'orca-arm64-download-bridge-'))
    try {
      const mismatchedBytes = Buffer.concat([triple.manifestBytes, Buffer.from('\n')])
      const baseAssets = [
        {
          id: 101,
          name: WINDOWS_ARM64_INSTALLER_ASSET,
          size: triple.exeBytes.length,
          state: 'uploaded'
        },
        {
          id: 102,
          name: WINDOWS_ARM64_BLOCKMAP_ASSET,
          size: triple.blockmapBytes.length,
          state: 'uploaded'
        },
        {
          id: 103,
          name: WINDOWS_ARM64_MANIFEST_ASSET,
          size: triple.manifestBytes.length,
          state: 'uploaded'
        }
      ]
      const releases = [
        {
          tag_name: 'v1.4.306',
          draft: false,
          prerelease: false,
          assets: [
            ...baseAssets,
            {
              id: 104,
              name: WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
              size: mismatchedBytes.length,
              state: 'uploaded'
            }
          ]
        },
        {
          tag_name: 'v1.4.305',
          draft: false,
          prerelease: false,
          assets: [
            ...baseAssets,
            {
              id: 105,
              name: WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET,
              size: triple.manifestBytes.length,
              state: 'uploaded'
            }
          ]
        }
      ]
      const assetBodies = new Map([
        [101, triple.exeBytes],
        [102, triple.blockmapBytes],
        [103, triple.manifestBytes],
        [104, mismatchedBytes],
        [105, triple.manifestBytes]
      ])
      const result = await downloadCarryForwardWindowsArm64Assets({
        repo: 'stablyai/orca',
        targetTag: 'v1.4.307',
        destDir: outDir,
        token: 'test-token',
        fetchImpl: async (url) => {
          if (url.includes('/releases?')) {
            return makeMockResponse(releases, { isJson: true })
          }
          const match = /\/releases\/assets\/(\d+)$/.exec(url)
          if (match && assetBodies.has(Number(match[1]))) {
            return makeMockResponse(assetBodies.get(Number(match[1])))
          }
          return makeMockResponse('not found', { status: 404 })
        }
      })
      expect(result.sourceTag).toBe('v1.4.305')
      expect(readFileSync(join(outDir, WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET))).toEqual(
        triple.manifestBytes
      )
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
