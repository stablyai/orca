import { EventEmitter } from 'node:events'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildChatHistorySweepSummary } from '../../../workspaces/cleanup/chat-history/chat-history-sweep-summary'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently
} from './codex-rollout-permanent-delete'
import { createCodexRolloutHistoryReferences } from './codex-rollout-history-references'
import {
  createCodexRolloutHistoryReferencesClient,
  type ReferencesWorker
} from './codex-rollout-history-references-client'
import type {
  CodexRolloutReferencesRequest,
  CodexRolloutReferencesResponse,
  CodexRolloutReferencesWorkerData
} from './codex-rollout-history-references-protocol'
import { rolloutStem } from './codex-rollout-names'

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
const RECENT = new Date('2026-01-02T11:59:50.000Z')
const LATE_FORK_SWEEP_TIME = new Date(2030, 2, 5, 12)
const LATE_FORK_WRITE_TIME = new Date(2030, 2, 5, 11, 59, 50)
const DATED = ['sessions', '2026', '11', '01']
const uuid = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
const NAMED = (n: number, date = '2026-11-01'): string =>
  `rollout-${date}T10-00-00-${uuid(n)}.jsonl`

let root: string | undefined

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function write(path: string, contents: string | Buffer, mtime: Date = WRITTEN): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
  utimesSync(path, mtime, mtime)
  return path
}

function paginatedRollout(cwd: string): string {
  return `${JSON.stringify({
    type: 'session_meta',
    payload: {
      session_id: 's',
      id: 'thread',
      timestamp: WRITTEN.toISOString(),
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.172.0',
      history_mode: 'paginated'
    }
  })}\n`
}

function forkRollout(cwd: string, parentId: string, opts: { attached?: boolean } = {}): string {
  return `${JSON.stringify({
    type: 'session_meta',
    payload: {
      session_id: 'f',
      id: 'fork',
      timestamp: WRITTEN.toISOString(),
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.172.0',
      history_mode: 'paginated',
      ...(opts.attached
        ? { attached_thread: true, forked_from_id: parentId }
        : { history_base: { thread_id: parentId, end_ordinal_exclusive: 1, end_byte_offset: 10 } })
    }
  })}\n`
}

function createInProcessReferencesWorker(data: CodexRolloutReferencesWorkerData): ReferencesWorker {
  const emitter = new EventEmitter()
  const controller = new AbortController()
  const refs = createCodexRolloutHistoryReferences(data.cachePath, controller.signal)
  let queue = Promise.resolve()

  const run = async (request: Exclude<CodexRolloutReferencesRequest, { op: 'abort' }>) => {
    switch (request.op) {
      case 'scan':
        return refs.scan(request.homes)
      case 'refresh':
        return refs.refresh(request.homes, request.verifyOnly)
      case 'getIncompleteReasons':
        return refs.getIncompleteReasons ? refs.getIncompleteReasons() : []
      case 'isReferenced':
        return refs.isReferenced(request.rolloutId)
      case 'hasAttachedChild':
        return refs.hasAttachedChild(request.threadId)
      case 'forget':
        return refs.forget(request.rolloutId, request.threadId)
      case 'save':
        await refs.save()
        return undefined
      default:
        throw new Error(`Unexpected request for the fork-index fixture: ${request.op}`)
    }
  }

  return Object.assign(emitter, {
    postMessage: (request: CodexRolloutReferencesRequest) => {
      if (request.op === 'abort') {
        controller.abort()
        return
      }
      queue = queue.then(async () => {
        let response: CodexRolloutReferencesResponse
        try {
          response = { id: request.id, ok: true, value: await run(request) }
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error))
          response = { id: request.id, ok: false, name: failure.name, message: failure.message }
        }
        emitter.emit('message', response)
      })
    },
    terminate: async () => 0
  })
}

function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function todayRolloutPath(home: string, id: number): string {
  return join(home, 'sessions', '2030', '03', '05', NAMED(id, '2030-03-05'))
}

describe('codex-rollout-history-references edge cases', () => {
  it.each([
    'fork',
    'attached child',
    'unfinished fork',
    'archived fork',
    'unrelated chat'
  ] as const)('checks for a late fork before unlinking an ancestor (%s)', async (child) => {
    vi.setSystemTime(LATE_FORK_SWEEP_TIME)
    root = mkdtempSync(join(tmpdir(), 'orca-codex-late-fork-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const parent = write(join(home, ...DATED, NAMED(2701)), paginatedRollout('/gone'))
    const childPath = todayRolloutPath(home, 2702)
    mkdirSync(dirname(childPath), { recursive: true })
    utimesSync(dirname(childPath), WRITTEN, WRITTEN)
    const archived = join(home, 'archived_sessions')
    mkdirSync(archived)
    utimesSync(archived, WRITTEN, WRITTEN)
    const finalPath = child === 'archived fork' ? join(archived, basename(childPath)) : childPath
    const content =
      child === 'unrelated chat'
        ? paginatedRollout('/live')
        : child === 'unfinished fork'
          ? ''
          : forkRollout('/live', uuid(2701), { attached: child === 'attached child' })
    const controller = new AbortController()
    const client = createCodexRolloutHistoryReferencesClient(
      controller.signal,
      createInProcessReferencesWorker
    )

    try {
      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => {
          write(childPath, content, LATE_FORK_WRITE_TIME)
          if (finalPath !== childPath) {
            renameSync(childPath, finalPath)
          }
          utimesSync(dirname(finalPath), LATE_FORK_WRITE_TIME, LATE_FORK_WRITE_TIME)
          return true
        },
        async () => ({ homes: [home], protectedRoots: [] }),
        client
      )

      expect(exists(parent)).toBe(child !== 'unrelated chat')
      expect(exists(finalPath)).toBe(true)
      expect(result.deleted).toBe(child === 'unrelated chat' ? 1 : 0)
      expect(result.failed).toBe(0)
    } finally {
      await client.close()
    }
  })

  it.each([1, 2])(
    'keeps the last ancestor copy when a fork appears during the final workspace check (%i copies)',
    async (copies) => {
      vi.setSystemTime(LATE_FORK_SWEEP_TIME)
      root = mkdtempSync(join(tmpdir(), 'orca-codex-late-fork-copy-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
      const content = paginatedRollout('/gone')
      const parent = write(join(home, ...DATED, NAMED(2703)), content)
      const ancestorPaths = [parent]
      if (copies === 2) {
        ancestorPaths.push(write(join(home, 'archived_sessions', NAMED(2703)), content))
      }
      const childPath = todayRolloutPath(home, 2704)
      mkdirSync(dirname(childPath), { recursive: true })
      utimesSync(dirname(childPath), WRITTEN, WRITTEN)

      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        undefined,
        async () => {
          if (ancestorPaths.filter(exists).length === 1) {
            write(childPath, forkRollout('/live', uuid(2703)), LATE_FORK_WRITE_TIME)
            utimesSync(dirname(childPath), LATE_FORK_WRITE_TIME, LATE_FORK_WRITE_TIME)
          }
          return true
        }
      )

      expect(ancestorPaths.filter(exists)).toHaveLength(1)
      expect(exists(childPath)).toBe(true)
      expect(result.failed).toBe(0)
    }
  )

  it('discovers a fork moved into a newly created archived_sessions dir during the sessions walk', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-new-archive-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    // Deliberately do NOT create archived_sessions before scan starts.
    const parent = write(join(home, ...DATED, NAMED(305)), paginatedRollout('/gone'))
    const activeFork = write(
      join(home, 'sessions', '2026', '11', '03', NAMED(306, '2026-11-03')),
      forkRollout('/live', uuid(305))
    )
    const activeForkDirReal = realpathSync(dirname(activeFork))
    const archivedDir = join(home, 'archived_sessions')
    const archivedFork = join(archivedDir, NAMED(306, '2026-11-03'))
    let createdAndMoved = false
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'codex-rollout-history-bases.json'),
      undefined,
      {
        onDirectoryListed: (dir) => {
          if (!createdAndMoved && dir === activeForkDirReal) {
            createdAndMoved = true
            mkdirSync(archivedDir, { recursive: true })
            renameSync(activeFork, archivedFork)
          }
        }
      }
    )

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references
    )

    expect(createdAndMoved).toBe(true)
    expect(exists(parent)).toBe(true)
    expect(exists(archivedFork)).toBe(true)
    expect(result.deleted).toBe(0)
  })

  it('keeps rolloutStem scoped to sessions/ and rejects archive-only paths', () => {
    const home = join(tmpdir(), 'orca-stem-home')
    const archivedOnly = join(home, 'archived_sessions', NAMED(309))
    const dated = join(home, ...DATED, NAMED(309))
    expect(rolloutStem([home], archivedOnly)).toBeNull()
    expect(rolloutStem([home], dated)).toBe(`2026/11/01/${NAMED(309)}`)
  })

  it('skips 100 mid-scan vanished files without serial retry sleeps', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-vanish-burst-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const target = write(join(home, ...DATED, NAMED(350)), paginatedRollout('/gone'))
    const burstDir = join(home, 'sessions', '2026', '11', '04')
    const vanishing = Array.from({ length: 100 }, (_, index) =>
      write(join(burstDir, NAMED(351 + index, '2026-11-04')), '')
    )
    const burstDirReal = realpathSync(burstDir)
    let unlinkedAll = false
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'codex-rollout-history-bases.json'),
      undefined,
      {
        onDirectoryListed: (dir) => {
          if (!unlinkedAll && dir === burstDirReal) {
            unlinkedAll = true
            for (const filePath of vanishing) {
              unlinkSync(filePath)
            }
          }
        }
      }
    )

    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    try {
      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: target }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        references
      )

      expect(unlinkedAll).toBe(true)
      expect(result.deleted).toBe(1)
      expect(timeoutSpy.mock.calls.filter(([, ms]) => ms === 50)).toHaveLength(0)
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'marks the scan incomplete and keeps parents when a rollout header hits a read error',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-read-err-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

      const parent = write(join(home, ...DATED, NAMED(380)), paginatedRollout('/gone'))
      const unreadableFork = write(
        join(home, ...DATED, NAMED(381)),
        forkRollout('/live', uuid(380))
      )
      chmodSync(unreadableFork, 0o000)

      const kept = createCodexRolloutDeleteKeptCounts()
      try {
        const result = await deleteCodexRolloutsPermanently(
          [{ agent: 'codex', filePath: parent }],
          async () => true,
          async () => ({ homes: [home], protectedRoots: [] }),
          undefined,
          async () => true,
          { referenceScope: 'backfill', kept }
        )

        expect(result.deleted).toBe(0)
        expect(exists(parent)).toBe(true)
        expect(kept.forkIndexIncomplete).toBe(1)
      } finally {
        chmodSync(unreadableFork, 0o644)
      }
    }
  )

  it('deletes all 50 old rollouts alongside 25 empty/partial rollouts without caching unsettled ones', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-unfinished-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const oldTargets: string[] = []
    for (let i = 1; i <= 50; i++) {
      oldTargets.push(write(join(home, ...DATED, NAMED(400 + i)), paginatedRollout('/gone')))
    }
    const unfinishedPaths: string[] = []
    for (let i = 1; i <= 25; i++) {
      const body = i % 2 === 0 ? '' : '{"type":"session_meta","payload":{"id":"part'
      unfinishedPaths.push(
        write(
          join(home, 'sessions', '2026', '12', '01', NAMED(500 + i, '2026-12-01')),
          body,
          RECENT
        )
      )
    }
    const futureParent = write(join(home, ...DATED, NAMED(600)), paginatedRollout('/gone'))

    const first = await deleteCodexRolloutsPermanently(
      oldTargets.map((filePath) => ({ agent: 'codex', filePath })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(first.deleted).toBe(50)
    expect(first.failed).toBe(0)
    expect(oldTargets.filter(exists)).toEqual([])
    expect(unfinishedPaths.filter(exists)).toHaveLength(25)

    // Once one unfinished rollout finishes writing its fork header, the next backfill protects its parent.
    write(unfinishedPaths[0], forkRollout('/live', uuid(600)))
    const second = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: futureParent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] })
    )

    expect(second.deleted).toBe(0)
    expect(exists(futureParent)).toBe(true)
  })

  it('re-checks newly created archived_sessions dirs across repeated client.scan calls', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-client-new-archive-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const parentId = uuid(1001)
    const parent = write(join(home, ...DATED, NAMED(1001)), paginatedRollout('/gone'))
    const controller = new AbortController()
    const client = createCodexRolloutHistoryReferencesClient(
      controller.signal,
      createInProcessReferencesWorker
    )

    try {
      expect(await client.scan([home])).toBe(true)
      write(
        join(home, 'archived_sessions', NAMED(1002)),
        forkRollout('/live', parentId, { attached: true })
      )

      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        client
      )

      expect(await client.hasAttachedChild(parentId)).toBe(true)
      expect(result.deleted).toBe(0)
      expect(exists(parent)).toBe(true)
    } finally {
      await client.close()
    }
  })

  it('keeps an empty plain rollout and its parent beside a compressed copy and logs the reason in sweep summary', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-empty-plain-zst-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const parentId = uuid(2001)
    const parent = write(join(home, ...DATED, NAMED(2001)), paginatedRollout('/gone'))
    const emptyPlain = write(join(home, ...DATED, NAMED(2002)), '')
    const compressedSibling = write(
      join(home, ...DATED, `${NAMED(2002)}.zst`),
      zstdCompressSync(forkRollout('/live', parentId))
    )

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteCodexRolloutsPermanently(
      [
        { agent: 'codex', filePath: parent },
        { agent: 'codex', filePath: emptyPlain }
      ],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      undefined,
      async () => true,
      { referenceScope: 'backfill', kept }
    )
    const summary = buildChatHistorySweepSummary({
      listed: 2,
      transcripts: result,
      groupKept: { stillExists: 0, notInParent: 0, listedClaim: 0, stillAllowedFalse: 0 },
      idleGrace: 0,
      resumedElsewhere: 0,
      unreadable: 0,
      codexKept: kept
    })

    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
    expect(exists(emptyPlain)).toBe(true)
    expect(exists(compressedSibling)).toBe(true)
    expect(kept.emptyPlainWithCompressedSibling).toBe(2)
    expect(summary.kept.emptyPlainWithCompressedSibling).toBe(2)
  })

  it('keeps the file and parent when an archived fork is restored after archived_sessions readdir and before header read', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-restore-after-readdir-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const parentId = uuid(2101)
    const parent = write(join(home, ...DATED, NAMED(2101)), paginatedRollout('/gone'))
    const forkName = NAMED(2102, '2026-10-15')
    const archivedFork = write(
      join(home, 'archived_sessions', forkName),
      forkRollout('/live', parentId)
    )
    const restoredDir = join(home, 'sessions', '2026', '10', '15')
    const restoredFork = join(restoredDir, forkName)
    const archivedDirReal = realpathSync(join(home, 'archived_sessions'))

    let restoredMidArchiveRead = false
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'codex-rollout-history-bases.json'),
      undefined,
      {
        onDirectoryListed: (dir) => {
          if (!restoredMidArchiveRead && dir === archivedDirReal) {
            restoredMidArchiveRead = true
            mkdirSync(restoredDir, { recursive: true })
            renameSync(archivedFork, restoredFork)
          }
        }
      }
    )

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references,
      async () => true,
      { referenceScope: 'backfill', kept }
    )
    const summary = buildChatHistorySweepSummary({
      listed: 1,
      transcripts: result,
      groupKept: { stillExists: 0, notInParent: 0, listedClaim: 0, stillAllowedFalse: 0 },
      idleGrace: 0,
      resumedElsewhere: 0,
      unreadable: 0,
      codexKept: kept
    })

    expect(restoredMidArchiveRead).toBe(true)
    expect(result.deleted).toBe(0)
    expect(exists(parent)).toBe(true)
    expect(exists(restoredFork)).toBe(true)
    expect(kept.archiveRestoredDuringScan).toBe(1)
    expect(summary.kept.archiveRestoredDuringScan).toBe(1)
    expect(await references.getIncompleteReasons?.()).toEqual(['archiveRestoredDuringScan'])
    // Repeated scans in the same sweep must stay incomplete so later targets cannot delete the parent.
    expect(await references.scan([home])).toBe(false)
  })

  it('keeps rollouts and propagates archiveRestoredDuringScan over worker IPC when restored before archived_sessions readdir', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-restore-before-archive-walk-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const parentId = uuid(2201)
    const parent = write(join(home, ...DATED, NAMED(2201)), paginatedRollout('/gone'))
    const archivedFork = write(
      join(home, 'archived_sessions', NAMED(2202)),
      forkRollout('/live', parentId)
    )
    const restoredFork = join(home, ...DATED, NAMED(2202))
    const parentDirReal = realpathSync(dirname(parent))

    let restoredDuringSessionsWalk = false
    const controller = new AbortController()
    const client = createCodexRolloutHistoryReferencesClient(controller.signal, (data) => {
      const emitter = new EventEmitter()
      const workerController = new AbortController()
      const refs = createCodexRolloutHistoryReferences(data.cachePath, workerController.signal, {
        onDirectoryListed: (dir) => {
          if (!restoredDuringSessionsWalk && dir === parentDirReal) {
            restoredDuringSessionsWalk = true
            renameSync(archivedFork, restoredFork)
          }
        }
      })
      let queue = Promise.resolve()
      return Object.assign(emitter, {
        postMessage: (request: CodexRolloutReferencesRequest) => {
          if (request.op === 'abort') {
            workerController.abort()
            return
          }
          queue = queue.then(async () => {
            const value =
              request.op === 'scan'
                ? await refs.scan(request.homes)
                : request.op === 'getIncompleteReasons'
                  ? await refs.getIncompleteReasons?.()
                  : request.op === 'isReferenced'
                    ? await refs.isReferenced(request.rolloutId)
                    : request.op === 'hasAttachedChild'
                      ? await refs.hasAttachedChild(request.threadId)
                      : request.op === 'forget'
                        ? await refs.forget(request.rolloutId, request.threadId)
                        : await refs.save()
            emitter.emit('message', { id: request.id, ok: true, value })
          })
        },
        terminate: async () => 0
      })
    })

    const kept = createCodexRolloutDeleteKeptCounts()
    try {
      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        client,
        async () => true,
        { referenceScope: 'backfill', kept }
      )
      const summary = buildChatHistorySweepSummary({
        listed: 1,
        transcripts: result,
        groupKept: { stillExists: 0, notInParent: 0, listedClaim: 0, stillAllowedFalse: 0 },
        idleGrace: 0,
        resumedElsewhere: 0,
        unreadable: 0,
        codexKept: kept
      })

      expect(restoredDuringSessionsWalk).toBe(true)
      expect(result.deleted).toBe(0)
      expect(exists(parent)).toBe(true)
      expect(exists(restoredFork)).toBe(true)
      expect(kept.archiveRestoredDuringScan).toBe(1)
      expect(summary.kept.archiveRestoredDuringScan).toBe(1)
      expect(await client.getIncompleteReasons?.()).toEqual(['archiveRestoredDuringScan'])
      expect(await client.scan([home])).toBe(false)
    } finally {
      await client.close()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'does not falsely trigger archiveRestoredDuringScan on in-place archive compression or symlinks',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-archive-no-fp-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

      const target = write(join(home, ...DATED, NAMED(2301)), paginatedRollout('/gone'))
      const archivedPlain = write(
        join(home, 'archived_sessions', NAMED(2302)),
        paginatedRollout('/live')
      )
      const archivedCompressed = `${archivedPlain}.zst`
      symlinkSync(join(root, 'nonexistent'), join(home, 'archived_sessions', NAMED(2303)))
      const targetDirReal = realpathSync(dirname(target))

      let compressedMidScan = false
      const references = createCodexRolloutHistoryReferences(
        join(root, 'user-data', 'codex-rollout-history-bases.json'),
        undefined,
        {
          onDirectoryListed: (dir) => {
            if (!compressedMidScan && dir === targetDirReal) {
              compressedMidScan = true
              unlinkSync(archivedPlain)
              write(archivedCompressed, zstdCompressSync(paginatedRollout('/live')))
            }
          }
        }
      )

      const kept = createCodexRolloutDeleteKeptCounts()
      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: target }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        references,
        async () => true,
        { referenceScope: 'backfill', kept }
      )

      expect(compressedMidScan).toBe(true)
      expect(result.deleted).toBe(1)
      expect(exists(target)).toBe(false)
      expect(kept.archiveRestoredDuringScan).toBe(0)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'follows an archived_sessions symlink switched during the sessions walk and keeps referenced parents',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-archive-symlink-switch-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

      const archiveA = join(root, 'archive-a')
      const archiveB = join(root, 'archive-b')
      mkdirSync(archiveA, { recursive: true })
      mkdirSync(archiveB, { recursive: true })
      const archivedLink = join(home, 'archived_sessions')
      symlinkSync(archiveA, archivedLink)

      const parentId = uuid(2401)
      const parent = write(join(home, ...DATED, NAMED(2401)), paginatedRollout('/gone'))
      write(join(archiveB, NAMED(2402)), forkRollout('/live', parentId))
      const parentDirReal = realpathSync(dirname(parent))

      let switched = false
      const references = createCodexRolloutHistoryReferences(
        join(root, 'user-data', 'codex-rollout-history-bases.json'),
        undefined,
        {
          onDirectoryListed: (dir) => {
            if (!switched && dir === parentDirReal) {
              switched = true
              unlinkSync(archivedLink)
              symlinkSync(archiveB, archivedLink)
            }
          }
        }
      )

      const result = await deleteCodexRolloutsPermanently(
        [{ agent: 'codex', filePath: parent }],
        async () => true,
        async () => ({ homes: [home], protectedRoots: [] }),
        references
      )

      expect(switched).toBe(true)
      expect(result.deleted).toBe(0)
      expect(exists(parent)).toBe(true)
      expect(await references.isReferenced(parentId)).toBe(true)
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps rollouts when pre-scan archived_sessions listing fails with a read error (never fails open)',
    async () => {
      root = mkdtempSync(join(tmpdir(), 'orca-codex-archive-unreadable-'))
      vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
      const home = join(root, 'codex')
      mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

      const parentId = uuid(2501)
      const parent = write(join(home, ...DATED, NAMED(2501)), paginatedRollout('/gone'))
      const archivedDir = join(home, 'archived_sessions')
      write(join(archivedDir, NAMED(2502)), forkRollout('/live', parentId))
      chmodSync(archivedDir, 0o000)

      const kept = createCodexRolloutDeleteKeptCounts()
      const references = createCodexRolloutHistoryReferences(
        join(root, 'user-data', 'codex-rollout-history-bases.json')
      )
      try {
        const result = await deleteCodexRolloutsPermanently(
          [{ agent: 'codex', filePath: parent }],
          async () => true,
          async () => ({ homes: [home], protectedRoots: [] }),
          references,
          async () => true,
          { referenceScope: 'backfill', kept }
        )

        expect(result.deleted).toBe(0)
        expect(exists(parent)).toBe(true)
        expect(kept.forkIndexIncomplete).toBe(1)
        expect(await references.getIncompleteReasons?.()).toEqual(['readError'])
        expect(await references.scan([home])).toBe(false)
      } finally {
        chmodSync(archivedDir, 0o755)
      }
    }
  )

  it('does not falsely trigger archiveRestoredDuringScan when compression removes a plain sibling whose compressed copy stays', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-complete-compression-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const home = join(root, 'codex')
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })

    const target = write(join(home, ...DATED, NAMED(2601)), paginatedRollout('/gone'))
    const archivedPlain = write(
      join(home, 'archived_sessions', NAMED(2602)),
      paginatedRollout('/live')
    )
    write(`${archivedPlain}.zst`, zstdCompressSync(paginatedRollout('/live')))
    const targetDirReal = realpathSync(dirname(target))

    let removedPlain = false
    const references = createCodexRolloutHistoryReferences(
      join(root, 'user-data', 'codex-rollout-history-bases.json'),
      undefined,
      {
        onDirectoryListed: (dir) => {
          if (!removedPlain && dir === targetDirReal) {
            removedPlain = true
            unlinkSync(archivedPlain)
          }
        }
      }
    )

    const kept = createCodexRolloutDeleteKeptCounts()
    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: target }],
      async () => true,
      async () => ({ homes: [home], protectedRoots: [] }),
      references,
      async () => true,
      { referenceScope: 'backfill', kept }
    )

    expect(removedPlain).toBe(true)
    expect(result.deleted).toBe(1)
    expect(exists(target)).toBe(false)
    expect(kept.archiveRestoredDuringScan).toBe(0)
  })
})
