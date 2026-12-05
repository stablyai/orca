import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import {
  NO_SHARED_HOSTS,
  setSharedHosts
} from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'
import { readKnownRuntimeHostIds } from './runtime-known-host-ids'
import { startRemovedServerFixture } from './removed-server.test-fixture'

describe('readKnownRuntimeHostIds', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-known-hosts-'))
    // Each case starts from a process that keeps no shares, whichever case runs first.
    setSharedHosts(NO_SHARED_HOSTS)
  })
  afterEach(async () => {
    setSharedHosts(NO_SHARED_HOSTS)
    await removeTempDirs([userDataPath])
  })

  // A removal pass acts on this list, so a server missing from it has its connections closed.
  it('lists a server saved while the kept shares were still loading', async () => {
    const fixture = await startRemovedServerFixture(userDataPath)
    let sharesLoaded = (): void => {}
    const loading = new Promise<void>((resolve) => (sharesLoaded = resolve))
    try {
      setSharedHosts({ ...NO_SHARED_HOSTS, ready: () => loading })

      const known = readKnownRuntimeHostIds(userDataPath)
      // Reads are answered in order, so a saved list read at the start of the call is over by now.
      expect(await readSavedRuntimeEnvironmentIds(userDataPath)).toEqual(new Set([fixture.keptId]))
      fixture.save([{ id: fixture.keptId }, { id: 'saved-while-loading' }])
      sharesLoaded()

      expect((await known)?.has('saved-while-loading')).toBe(true)
    } finally {
      // Released even when a step failed, so the read never outlives the test.
      sharesLoaded()
      fixture.close()
    }
  })

  it('cannot say while the kept shares are unreadable', async () => {
    // A readable saved list, so only the shares can be why nothing is known.
    writeFileSync(
      getEnvironmentStorePath(userDataPath),
      JSON.stringify({ version: 1, environments: [] })
    )
    await expect(readKnownRuntimeHostIds(userDataPath)).resolves.toEqual(new Set())
    setSharedHosts({ ...NO_SHARED_HOSTS, keptEnvironmentIds: () => null })

    await expect(readKnownRuntimeHostIds(userDataPath)).resolves.toBeNull()
  })
})
