import { EventEmitter } from 'node:events'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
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

const WRITTEN = new Date('2026-01-01T12:00:00.000Z')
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
        return refs.scan(request.homes, request.imported)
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

  it.each([
    ['only in the import folder', []],
    ['also in a home that deletes it first', [2803, 2801, 2802]],
    ['also in a home that deletes it last', [2801, 2802, 2803]]
  ])('keeps the parent of a fork that is %s', async (_where, order) => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-import-fork-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const [home, imported] = [join(root, 'codex'), join(root, 'import')]
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    const parent = write(join(home, ...DATED, NAMED(2801)), paginatedRollout('/gone'))
    const unrelated = write(join(home, ...DATED, NAMED(2802)), paginatedRollout('/gone'))
    const fork = join(home, ...DATED, NAMED(2803))
    write(join(imported, 'archived_sessions', NAMED(2803)), forkRollout('/live', uuid(2801)))
    utimesSync(join(imported, 'archived_sessions'), WRITTEN, WRITTEN)
    if (order.length > 0) {
      write(fork, forkRollout('/live', uuid(2801)))
    }
    const targets = order.length > 0 ? order : [2801, 2802]

    const result = await deleteCodexRolloutsPermanently(
      targets.map((n) => ({ agent: 'codex', filePath: join(home, ...DATED, NAMED(n)) })),
      async () => true,
      async () => ({ homes: [home], protectedRoots: [imported] })
    )

    expect([parent, unrelated, fork].map(exists)).toEqual([true, false, false])
    expect(result).toMatchObject({ deleted: targets.length - 1, failed: 0 })
  })

  it('keeps the parent when its fork appears in the import folder during the sweep', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-codex-import-late-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const [home, imported] = [join(root, 'codex'), join(root, 'import', 'archived_sessions')]
    mkdirSync(join(home, 'thread-writer-locks'), { recursive: true })
    mkdirSync(imported, { recursive: true })
    utimesSync(imported, WRITTEN, WRITTEN)
    const parent = write(join(home, ...DATED, NAMED(2811)), paginatedRollout('/gone'))

    const result = await deleteCodexRolloutsPermanently(
      [{ agent: 'codex', filePath: parent }],
      async () => {
        write(join(imported, NAMED(2812)), forkRollout('/live', uuid(2811)))
        return true
      },
      async () => ({ homes: [home], protectedRoots: [dirname(imported)] })
    )

    expect(exists(parent)).toBe(true)
    expect(result).toMatchObject({ deleted: 0, failed: 0 })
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
})
