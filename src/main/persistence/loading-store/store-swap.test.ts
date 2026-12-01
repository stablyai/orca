import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { closeTestStores, createSqliteTestStore } from '../persistence-test-harness'
import { makeSwappableStore, swapStore } from './store-swap'

const directory = mkdtempSync(join(tmpdir(), 'orca-store-observers-'))
afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

it('invalidates state caches at cutover and observes only the new store afterward', () => {
  const a = createSqliteTestStore(Store, { dataFile: join(directory, 'a', 'orca-data.json') })
  const b = createSqliteTestStore(Store, { dataFile: join(directory, 'b', 'orca-data.json') })
  const live = makeSwappableStore(a)
  const seen: string[] = []
  let sessions = 0
  const unsubscribe = live.onStateWritten(() =>
    seen.push(live.getWorkspaceSession().activeRepoId ?? 'none')
  )
  const stopSessions = live.onWorkspaceSessionWritten(() => sessions++)
  a.patchWorkspaceSession({ activeRepoId: 'a' })
  b.patchWorkspaceSession({ activeRepoId: 'b' })
  swapStore(b)
  expect(seen).toEqual(['a', 'b'])
  a.patchWorkspaceSession({ activeRepoId: 'old' })
  b.patchWorkspaceSession({ activeRepoId: 'new' })
  expect(seen).toEqual(['a', 'b', 'new'])
  expect(sessions).toBe(2)
  unsubscribe()
  stopSessions()
  b.patchWorkspaceSession({ activeRepoId: 'unsubscribed' })
  expect(seen).toHaveLength(3)
})
