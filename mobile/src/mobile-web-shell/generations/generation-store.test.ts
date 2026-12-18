import { describe, expect, it } from 'vitest'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import { createFakeGenerationFileSystem } from './generation-file-system-fake'
import { createGenerationStore } from './generation-store'
import { deriveHostCacheKey } from './host-cache-key'

const HOST_KEY = deriveHostCacheKey('host-1')
const ASSETS = [
  {
    path: 'index.html',
    byteLength: 12,
    sha256: 'a'.repeat(64),
    contentType: 'text/html; charset=utf-8'
  }
]
const BUILD_ID = computeMobileWebBundleId(ASSETS)
const MANIFEST_JSON = JSON.stringify({
  schemaVersion: 1,
  buildId: BUILD_ID,
  desktopVersion: '1.4.200',
  runtimeProtocolVersion: 1,
  minCompatibleRuntimeProtocolVersion: 1,
  pageVersion: 4,
  entrypoint: 'index.html',
  totalBytes: 12,
  routes: [{ pathname: '/h/[hostId]', grants: [] }],
  assets: ASSETS
})

describe('generation store activeMemo invalidation', () => {
  it('invalidates activeMemo when the memoized generation manifest disappears from disk', async () => {
    const fs = createFakeGenerationFileSystem()
    const store = createGenerationStore({ fileSystem: fs })
    const manifestUri = `${fs.rootUri}/${HOST_KEY}/generations/${BUILD_ID}/manifest.json`
    await fs.writeText(manifestUri, MANIFEST_JSON)

    const first = await store.readActiveGeneration(HOST_KEY)
    expect(first?.buildId).toBe(BUILD_ID)

    // Simulate OS cache eviction removing local files out from under activeMemo.
    await fs.delete(manifestUri)

    const second = await store.readActiveGeneration(HOST_KEY)
    expect(second).toBeNull()
  })

  it('activateStaged preserves held build files while another reader holds it and commits once unread', async () => {
    const fs = createFakeGenerationFileSystem()
    const store = createGenerationStore({ fileSystem: fs })
    const manifestUri = `${fs.rootUri}/${HOST_KEY}/generations/${BUILD_ID}/manifest.json`
    await fs.writeText(manifestUri, MANIFEST_JSON)

    const nextAssets = [
      {
        path: 'index.html',
        byteLength: 13,
        sha256: 'b'.repeat(64),
        contentType: 'text/html; charset=utf-8'
      }
    ]
    const nextBuildId = computeMobileWebBundleId(nextAssets)
    const stagedResult = {
      manifest: {
        schemaVersion: 1,
        buildId: nextBuildId,
        runtimeProtocolVersion: 1,
        minCompatibleRuntimeProtocolVersion: 1,
        pageVersion: 4,
        entrypoint: 'index.html',
        totalBytes: 13,
        routes: [{ pathname: '/h/[hostId]', grants: [] }],
        assets: nextAssets
      },
      assets: new Map([['index.html', new Uint8Array(13)]]),
      reused: [],
      totalBytes: 13,
      elapsedMs: 10
    }

    // Another mounted page holds BUILD_ID: activateStaged defers instead of deleting held files.
    const hold = store.holdGeneration(HOST_KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    const stagedDeferred = await store.stageGeneration(HOST_KEY, stagedResult)
    expect(await store.activateStaged(stagedDeferred)).toBeNull()
    expect(store.isDeferredForReaders(HOST_KEY, nextBuildId)).toBe(true)
    expect(await fs.fileExists(manifestUri)).toBe(true)

    // Releasing the hold lets the next active read commit the deferred stage cleanly.
    hold.release()
    expect(store.isDeferredForReaders(HOST_KEY, nextBuildId)).toBe(false)
    expect((await store.readActiveGeneration(HOST_KEY))?.buildId).toBe(nextBuildId)

    // When another reader already holds the SAME active build, activateStaged reuses it instead of deferring.
    const sameBuildHold = store.holdGeneration(HOST_KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    const restagedSame = await store.stageGeneration(HOST_KEY, stagedResult)
    expect((await store.activateStaged(restagedSame))?.buildId).toBe(nextBuildId)
    sameBuildHold.release()

    // After deleteHostCache (no active build left on disk), activateStaged commits even if another screen still holds a handle.
    const postDeleteHold = store.holdGeneration(HOST_KEY, {
      swap: () => {},
      askAgain: () => 0,
      latestRound: () => 0
    })
    await store.deleteHostCache(HOST_KEY)
    const stagedAfterDelete = await store.stageGeneration(HOST_KEY, stagedResult)
    expect((await store.activateStaged(stagedAfterDelete))?.buildId).toBe(nextBuildId)
    postDeleteHold.release()

    // With no readers holding the build, activateStaged commits immediately.
    const thirdAssets = [
      {
        path: 'index.html',
        byteLength: 14,
        sha256: 'c'.repeat(64),
        contentType: 'text/html; charset=utf-8'
      }
    ]
    const thirdBuildId = computeMobileWebBundleId(thirdAssets)
    const stagedImmediate = await store.stageGeneration(HOST_KEY, {
      ...stagedResult,
      manifest: {
        ...stagedResult.manifest,
        buildId: thirdBuildId,
        totalBytes: 14,
        assets: thirdAssets
      },
      assets: new Map([['index.html', new Uint8Array(14)]]),
      totalBytes: 14
    })
    expect((await store.activateStaged(stagedImmediate))?.buildId).toBe(thirdBuildId)
  })
})
