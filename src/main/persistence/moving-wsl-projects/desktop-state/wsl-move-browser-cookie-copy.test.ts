import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { getEnvironmentStorePath } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { planBrowserPartitionCookieCopy } from '../../../browser/cookies/browser-partition-cookie-copy-plan'
import { emptyWslMoveBrowserCookieCopyCounts } from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import {
  beginCookiePartitionClear,
  bumpCookieTargetEpoch,
  clientCookieTargetKey,
  wasCookiePartitionClearedSince,
  readCookieTargetEpoch,
  snapshotCookieImportPartitionGenerations
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { skipPendingWslMoveBrowserCookieCopies } from './wsl-move-browser-cookie-copy'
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
    let visible = false
    const written: string[] = []
    const domains: string[] = []
    const profiles = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
    registerWslMoveBrowserCookieStore({
      userDataPath,
      sessionsReady: () => true,
      orcaProfileId: () => 'local',
      listEnvironments: async () => {
        if (!visible) {
          return []
        }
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
        profiles.map((id) => ({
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
      reserveHostPartitions: (_, ids) => ({
        partitions: ids.map((id) => `dest-${id}`),
        release: () => {}
      }),
      captureHostEpoch: () => () => true,
      readProfileEpoch: (environmentId, id) =>
        readCookieTargetEpoch(clientCookieTargetKey(environmentId, id)),
      snapshotPartitionGenerations: snapshotCookieImportPartitionGenerations,
      wasPartitionCleared: wasCookiePartitionClearedSince,
      copyCookies: async (source, destination, isCurrent, _generations, excludeGoogle) => {
        if (destination === 'dest-a') {
          const sourceRows = ['.google.com', 'accounts.google.com', 'example.com'].map(
            (domain) => ({
              name: 'SID',
              domain,
              value: 'login',
              path: '/',
              session: true
            })
          )
          const { writes } = planBrowserPartitionCookieCopy(sourceRows, [], { excludeGoogle })
          domains.push(...writes.map((row) => row.domain ?? ''))
        }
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
          // A restart has no epoch for this clear. The journal alone has to prevent the retry.
          skipPendingWslMoveBrowserCookieCopies(userDataPath, cutover.destinationEnvironmentId, 'a')
          throw new Error('flush failed')
        }
      }
    })
    const runPass = async () => {
      written.length = 0
      await runWslMoveDesktopRewritePass({ userDataPath, warn: () => {} })
      return listWslMoveCutovers(userDataPath)[0]
    }
    // Neither an unreadable registry nor a filtered-out saved host establishes removal.
    expect((await runPass()).rewrittenStores).toEqual([])
    writeFileSync(
      getEnvironmentStorePath(userDataPath),
      JSON.stringify({
        version: 1,
        environments: [{ id: cutover.destinationEnvironmentId, kind: 'future' }]
      })
    )
    const hidden = await runPass()
    expect(hidden.rewrittenStores).toEqual([])
    expect(hidden.browserCookieCopy).toBeUndefined()
    visible = true
    expect((await runPass()).browserCookieCopy).toMatchObject({
      skippedProfileIds: ['b', 'c', 'd', 'e', 'f', 'g', 'h']
    })
    expect(written).toEqual(['dest-a'])

    expect(domains.splice(0)).toEqual(['.google.com', 'accounts.google.com', 'example.com'])
    skipPendingWslMoveBrowserCookieCopies(
      userDataPath,
      cutover.destinationEnvironmentId,
      'a',
      'google'
    )
    beginCookiePartitionClear('dest-a', 'google')()
    failure = 'route'
    expect((await runPass()).browserCookieCopy).toMatchObject({
      skippedProfileIds: ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
    })
    expect(written).toEqual(['dest-a', 'dest-i'])

    expect(domains.splice(0)).toEqual(['example.com'])
    failure = 'flush'
    expect((await runPass()).rewrittenStores).toEqual([])
    expect(written).toEqual(['dest-a'])

    expect(domains.splice(0)).toEqual(['example.com'])
    failure = null
    profiles.push(...Array.from({ length: 257 }, (_, id) => String(id)))
    const committed = await runPass()
    expect(committed.rewrittenStores).toEqual(['browser-cookies'])
    expect(written).not.toContain('dest-a')
    expect(written).toContain('dest-256')

    seedWslMoveCutover(userDataPath, { ...committed, phase: 'retained' })
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture('move-2', 'destination-committed', { supersedesMigrationId: 'move-1' })
    )
    profiles.push('new')
    await runPass()
    expect(written).toEqual(['dest-new'])
  } finally {
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
