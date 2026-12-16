import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { emptyWslMoveBrowserCookieCopyCounts } from '../../../../shared/wsl-move/wsl-move-browser-cookie-copy'
import {
  beginCookiePartitionClear,
  readCookieImportPartitionGeneration
} from '../../../browser/cookies/refresh/browser-cookie-import-record'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { runWslMoveBrowserCookieCopy } from './wsl-move-browser-cookie-copy'

it('respects clears of later source and destination jars during the first profile copy', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-cookie-copy-'))
  try {
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    seedWslMoveCutover(userDataPath, cutover)
    const written = await runWslMoveBrowserCookieCopy(
      {
        userDataPath,
        sessionsReady: () => true,
        orcaProfileId: () => 'local',
        listEnvironments: () => [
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
        ],
        listBrowserProfiles: () =>
          ['a', 'b', 'c', 'd'].map((id) => ({ id, partition: `source-${id}` })),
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
        readPartitionGeneration: readCookieImportPartitionGeneration,
        copyCookies: async (source) => {
          if (source === 'source-a') {
            beginCookiePartitionClear('dest-b')()
            beginCookiePartitionClear('source-c')()
          }
          return emptyWslMoveBrowserCookieCopyCounts()
        },
        flushCookies: async () => {}
      },
      { cutover }
    )
    expect(written).toEqual(['dest-a', 'dest-d'])
  } finally {
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
