import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { emptyWslMoveBrowserCookieCopyCounts } from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import {
  beginCookiePartitionClear,
  bumpCookieTargetEpoch,
  clientCookieTargetKey,
  readCookieImportPartitionGeneration,
  readCookieTargetEpoch,
  snapshotCookieImportPartitionGenerations
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { registerWslMoveBrowserCookieStore } from './wsl-move-browser-cookie-store'
import { runWslMoveDesktopRewritePass } from './wsl-move-desktop-rewrite'
import { resetWslMoveDesktopRewriteStoresForTests } from './wsl-move-desktop-rewrite-stores'

it('keeps cleared profiles skipped across interrupted copies and failed flushes', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-cookie-copy-'))
  try {
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    seedWslMoveCutover(userDataPath, cutover)
    const clearRoute = (id: string) =>
      bumpCookieTargetEpoch(clientCookieTargetKey(cutover.destinationEnvironmentId, id))
    clearRoute('h')
    let failure: 'partition' | 'route' | 'flush' | null = 'partition'
    const written: string[] = []
    registerWslMoveBrowserCookieStore({
      userDataPath,
      sessionsReady: () => true,
      orcaProfileId: () => 'local',
      listEnvironments: async () => {
        await Promise.resolve()
        if (failure === 'partition') {
          beginCookiePartitionClear('dest-d')()
          beginCookiePartitionClear('source-e')()
          clearRoute('g')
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
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => ({
          id,
          partition: `source-${id}`
        })),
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
      readProfileEpoch: (environmentId, id) =>
        readCookieTargetEpoch(clientCookieTargetKey(environmentId, id)),
      snapshotPartitionGenerations: snapshotCookieImportPartitionGenerations,
      readPartitionGeneration: readCookieImportPartitionGeneration,
      copyCookies: async (source, destination, isCurrent) => {
        if (failure === 'partition' && source === 'source-f') {
          beginCookiePartitionClear(destination)()
          throw new Error('browser_partition_cookie_copy_canceled')
        }
        written.push(destination)
        if (failure === 'partition' && source === 'source-a') {
          beginCookiePartitionClear('dest-b')()
          beginCookiePartitionClear('source-c')()
        }
        if (failure === 'route' && source === 'source-i') {
          clearRoute('i')
          if (!isCurrent()) {
            throw new Error('browser_partition_cookie_copy_canceled')
          }
        }
        return emptyWslMoveBrowserCookieCopyCounts()
      },
      flushCookies: async () => {
        if (failure === 'flush') {
          throw new Error('flush failed')
        }
      }
    })
    const runPass = async () => {
      written.length = 0
      await runWslMoveDesktopRewritePass({ userDataPath, warn: () => {} })
      return listWslMoveCutovers(userDataPath)[0]
    }
    expect((await runPass()).browserCookieCopy).toMatchObject({
      skippedProfileIds: ['b', 'c', 'd', 'e', 'f', 'g', 'h']
    })
    expect(written).toEqual(['dest-a'])

    failure = 'route'
    expect((await runPass()).browserCookieCopy).toMatchObject({
      skippedProfileIds: ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
    })
    expect(written).toEqual(['dest-a', 'dest-i'])

    failure = 'flush'
    expect((await runPass()).rewrittenStores).toEqual([])
    expect(written).toEqual(['dest-a'])

    failure = null
    expect((await runPass()).rewrittenStores).toEqual(['browser-cookies'])
    expect(written).toEqual(['dest-a'])
  } finally {
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
