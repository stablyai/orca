import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { emptyWslMoveBrowserCookieCopyCounts } from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import {
  beginCookiePartitionClear,
  readCookieImportPartitionGeneration,
  snapshotCookieImportPartitionGenerations
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { registerWslMoveBrowserCookieStore } from './wsl-move-browser-cookie-store'
import { runWslMoveDesktopRewritePass } from './wsl-move-desktop-rewrite'
import { resetWslMoveDesktopRewriteStoresForTests } from './wsl-move-desktop-rewrite-stores'

it('respects clears during lookup and copying even when a failed flush retries the move', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-cookie-copy-'))
  try {
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    seedWslMoveCutover(userDataPath, cutover)
    let retry = false
    const written = new Set<string>()
    registerWslMoveBrowserCookieStore({
      userDataPath,
      sessionsReady: () => true,
      orcaProfileId: () => 'local',
      listEnvironments: async () => {
        await Promise.resolve()
        if (!retry) {
          beginCookiePartitionClear('dest-d')()
          beginCookiePartitionClear('source-e')()
        }
        return [
          {
            id: 'wsl:Ubuntu',
            name: 'Ubuntu',
            createdAt: 0,
            updatedAt: 0,
            lastUsedAt: null,
            runtimeId: null,
            endpoints: [],
            preferredEndpointId: 'local'
          }
        ]
      },
      listBrowserProfiles: () =>
        ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, partition: `source-${id}` })),
      resolveHostStorage: () => ({
        kind: 'stable',
        storage: {
          orcaProfileId: 'local',
          storageScope: 'scope',
          authorityConnectionIdentity: 'host',
          pairingAuthorityConnectionIdentity: 'pairing'
        }
      }),
      bindHostPartition: (_, id) => `dest-${id}`,
      captureHostEpoch: () => () => true,
      snapshotPartitionGenerations: snapshotCookieImportPartitionGenerations,
      readPartitionGeneration: readCookieImportPartitionGeneration,
      copyCookies: async (source, destination) => {
        written.add(destination)
        if (!retry && source === 'source-a') {
          beginCookiePartitionClear('dest-b')()
          beginCookiePartitionClear('source-c')()
        }
        return emptyWslMoveBrowserCookieCopyCounts()
      },
      flushCookies: async () => {
        if (!retry) {
          throw new Error('flush failed')
        }
      }
    })
    await runWslMoveDesktopRewritePass({ userDataPath, warn: () => {} })
    expect(listWslMoveCutovers(userDataPath)[0].rewrittenStores).toEqual([])
    expect([...written]).toEqual(['dest-a', 'dest-f'])

    retry = true
    written.clear()
    await runWslMoveDesktopRewritePass({ userDataPath })
    expect(listWslMoveCutovers(userDataPath)[0].rewrittenStores).toEqual(['browser-cookies'])
    expect([...written]).toEqual(['dest-a', 'dest-f'])
  } finally {
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
