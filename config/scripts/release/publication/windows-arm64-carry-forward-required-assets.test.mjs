import { createHash } from 'node:crypto'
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
  WINDOWS_X64_BRIDGE_MANIFEST_ASSET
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

describe('windows-arm64-carry-forward required assets', () => {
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
          name === WINDOWS_X64_BRIDGE_MANIFEST_ASSET ||
          name === 'latest-linux.yml' ||
          name === 'latest-linux-arm64.yml'
        ) {
          body = Buffer.from('version: 1.4.306\n')
        } else if (
          name === WINDOWS_ARM64_MANIFEST_ASSET ||
          name === WINDOWS_ARM64_BRIDGE_MANIFEST_ASSET
        ) {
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
})
