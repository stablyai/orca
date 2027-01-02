import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchScanRoots } from '../discovery/session-search-scan-roots'
import { SessionSearchEngine } from '../query/session-search-engine'
import { createChildSessionSearchService } from '../session-search-child-service'
import { createSessionSearchService } from '../session-search-service'
import { searchSessionService, setSessionSearchService } from '../session-search-service-registry'
import { SessionSearchDirectStore } from '../storage/session-search-direct-store'
import type { SessionSearchClock } from './session-search-clock'
import { SessionSearchIndexer } from './session-search-indexer'
import type { SessionSearchIndexerOptions } from './session-search-indexer-options'
import { openSessionSearchIndexerHarness } from './session-search-indexer-test-fixture'
import { userRecord } from './session-search-transcript-fixtures'

const FIXED_NOW_MS = 1_750_000_000_000
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  setSessionSearchService(null)
  const pending = cleanups.splice(0)
  for (let index = pending.length - 1; index >= 0; index--) {
    await pending[index]?.()
  }
})

function manualClock(): SessionSearchClock {
  let nextId = 1
  return {
    now: () => FIXED_NOW_MS,
    setTimeout: () => nextId++,
    clearTimeout: () => undefined
  }
}

type IndexerTestOverrides = {
  passDeadlineMs?: number
  resolveRoots?: SessionSearchIndexerOptions['resolveRoots']
}

async function openIndexer(
  name: string,
  buildOverrides?: (roots: SessionSearchScanRoots) => IndexerTestOverrides
) {
  const harness = await openSessionSearchIndexerHarness(name)
  const errors: unknown[] = []
  const indexer = new SessionSearchIndexer({
    databasePath: harness.databasePath,
    roots: harness.roots,
    historyDays: null,
    clock: manualClock(),
    onError: (error) => errors.push(error),
    createStore: ({ databasePath, onError, onInvalidated }) =>
      new SessionSearchDirectStore(databasePath, onError, onInvalidated),
    ...buildOverrides?.(harness.roots)
  })
  cleanups.push(async () => {
    await indexer.close()
    await harness.cleanup()
  })
  return { harness, indexer, errors }
}

async function writeTranscript(dir: string, index: number, content: string): Promise<string> {
  const sessionId = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  const filePath = join(dir, `${sessionId}.jsonl`)
  await mkdir(dir, { recursive: true })
  await writeFile(filePath, `${userRecord(index, content, sessionId)}\n`)
  return sessionId
}

describe('SessionSearchIndexer.reconcile', () => {
  it('rejects reconcile and in-flight joiners when a pass throws, then recovers', async () => {
    let failDeferred: PromiseWithResolvers<SessionSearchScanRoots> | null = null
    let entered: PromiseWithResolvers<void> | null = null
    const { indexer, errors } = await openIndexer('indexer-reconcile-error', (roots) => ({
      resolveRoots: () => {
        if (!failDeferred) {
          return Promise.resolve(roots)
        }
        entered?.resolve()
        return failDeferred.promise
      }
    }))

    await indexer.initialize()
    await indexer.start()

    failDeferred = Promise.withResolvers<SessionSearchScanRoots>()
    entered = Promise.withResolvers<void>()
    const direct = indexer.reconcile({ full: true })
    await entered.promise
    const joined = indexer.reconcile({ full: true, joinInFlightFull: true })

    const directCheck = expect(direct).rejects.toThrow('root enumeration failed')
    const joinedCheck = expect(joined).rejects.toThrow('root enumeration failed')
    failDeferred.reject(new Error('root enumeration failed'))
    await Promise.all([directCheck, joinedCheck])
    expect(errors).toHaveLength(1)

    failDeferred = null
    entered = null
    await expect(indexer.reconcile({ full: true })).resolves.toBeUndefined()
    expect(indexer.status().phase).toBe('current')
  })

  it('rejects reconcile when passDeadlineMs expires with unread work', async () => {
    const { harness, indexer, errors } = await openIndexer('indexer-reconcile-deadline', () => ({
      passDeadlineMs: 0
    }))

    await indexer.initialize()
    await indexer.start()

    await writeTranscript(harness.claudeProjectDir, 1, 'first transcript message')
    await writeTranscript(harness.claudeProjectDir, 2, 'second transcript message')

    await expect(indexer.reconcile({ full: true })).rejects.toThrow('passDeadlineMs')
    expect(errors).toEqual([])
    expect(indexer.status()).toMatchObject({ phase: 'indexing', filesIndexed: 1, filesDue: 1 })

    await expect(indexer.reconcile({ full: true })).resolves.toBeUndefined()
    expect(indexer.status()).toMatchObject({ phase: 'current', filesIndexed: 2, filesDue: 0 })
  })

  it('marks freshness truncated in searchSessionService when reconcile rejects', async () => {
    let failResolve = false
    const { harness, indexer } = await openIndexer('indexer-reconcile-search', (roots) => ({
      resolveRoots: () =>
        failResolve ? Promise.reject(new Error('disk busy')) : Promise.resolve(roots)
    }))

    const sessionId = await writeTranscript(harness.claudeProjectDir, 1, 'reconcileneedle')
    await indexer.initialize()
    await indexer.start()

    const readerDb = new SyncDatabase(harness.databasePath, { readonly: true })
    cleanups.push(() => readerDb.close())
    const engine = new SessionSearchEngine(readerDb)
    const baseService = createSessionSearchService({ engine, indexer })
    setSessionSearchService(baseService)

    failResolve = true
    const stale = await searchSessionService(
      { query: 'reconcileneedle', freshness: 'wait-until-current' },
      'ipc',
      5_000
    )
    expect(stale).toMatchObject({ kind: 'results', truncated: { freshness: true } })
    const hitIds = stale.kind === 'results' ? stale.hits.map((hit) => hit.sessionId) : []
    expect(hitIds).toEqual([sessionId])

    setSessionSearchService(createChildSessionSearchService(baseService))
    const childStale = await searchSessionService(
      { query: 'reconcileneedle', freshness: 'wait-until-current' },
      'ipc',
      5_000
    )
    expect(childStale).toMatchObject({ kind: 'results', truncated: { freshness: true } })
    const childHitIds =
      childStale.kind === 'results' ? childStale.hits.map((hit) => hit.sessionId) : []
    expect(childHitIds).toEqual([sessionId])

    failResolve = false
    const fresh = await searchSessionService(
      { query: 'reconcileneedle', freshness: 'wait-until-current' },
      'ipc',
      5_000
    )
    expect(fresh).toMatchObject({ kind: 'results', truncated: { freshness: false } })
  })
})
