import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { resolveOrcadReleaseBaseUrl } from '../orcad/updates/orcad-release-source'
import { bunAotRuntimeDownloadUrl } from '../runtime/bun-aot-runtime-download'
import { resolveRemoteServerReleaseTarget } from './releases/remote-server-release-policy'

// Why: the shared setup switches the upstream feed on; this suite asserts the shipped value.
vi.unmock('../../shared/upstream-services')

describe('Quibo builds never pull upstream builds', () => {
  it('publishes update metadata for Quibo', () => {
    const config = createRequire(import.meta.url)('../../../config/electron-builder.config.cjs')
    expect(config.publish).toMatchObject({ owner: 'omarjesusperezortiz', repo: 'quibo' })
  })

  it('downloads server and runtime binaries from Quibo only', () => {
    expect(resolveOrcadReleaseBaseUrl().baseUrl).toBe(
      'https://github.com/omarjesusperezortiz/quibo/releases'
    )
    expect(bunAotRuntimeDownloadUrl('1.2.3', 'linux', 'x64')).toBe(
      'https://github.com/omarjesusperezortiz/quibo/releases/download/v1.2.3/orca-runtime-linux-x64'
    )
  })

  it('offers remote servers no upstream release', async () => {
    const fetchReleaseTags = vi.fn()
    await expect(
      resolveRemoteServerReleaseTarget(
        { currentVersion: '1.2.3', hostPlatform: 'linux', installMode: 'interactive' },
        {},
        { emergencyFloor: null, memberChannel: null, getUpdateDelayDays: null },
        { fetchReleaseTags }
      )
    ).resolves.toEqual({ kind: 'not-available', delayedUpdate: null })
    expect(fetchReleaseTags).not.toHaveBeenCalled()
  })
})
