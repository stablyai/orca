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
})
