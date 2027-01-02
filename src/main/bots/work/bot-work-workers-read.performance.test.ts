// Incident (#52181): Synchronous N+1 SQLite loops in bot-work-workers-read and session-workers-method
// plus a LinkedWorkerStates cache doom loop caused 12x 3.5-6.1s main-thread freezes on macOS.
// Incident (#101355): BotWorkRecord.listActive bypassed readLocalWorkspacePr and LinkedWorkerStates,
// spawning git worktree list and re-reading settled local workers on every 15s refresh.
// This contract enforces O(1) batched lineage/row reads, exact parity with point lookups,
// race-free per-dispatch write tracking, shared cached worker reads, and zero git-meta RPCs.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { makeRepo } from '../../persistence/persistence-test-harness'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readFollowUpLineageIds } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import SyncDatabase from '../../sqlite/sync-database'
import { BotItemLinkJoin } from '../items/bot-items-link-join'
import { LinkedWorkerStates } from '../items/bot-items-linked-worker-states'
import type { BotWorkLinkStore } from './bot-work-local-workspace'
import { inProcessBotWork } from './bot-work-ops'
import { BotWorkRecord, type BotWorkWorker } from './bot-work-record'
import { workspaceReader, type BotWorkRuntime } from './bot-work-runtime'
import { BotWorkStore } from './bot-work-store'
import * as botWorkWorkersRead from './bot-work-workers-read'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  db.close()
})

function createWorkerChain(hops: number, targetDb = db): string[] {
  const ids: string[] = []
  let prev: string | undefined
  for (let i = 0; i < hops; i += 1) {
    const task = targetDb.tasks.createTask({ runId: 'run_legacy_local', spec: `Step ${i}` })
    const { dispatch } = targetDb.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 50,
      taskId: task.id,
      followUpOf: prev,
      startOptions: { agent: 'codex' }
    })
    targetDb.dispatchCompletion.failDispatch(dispatch.id, `exit ${i}`, {
      workerProcessExited: true
    })
    ids.push(dispatch.id)
    prev = dispatch.id
  }
  return ids
}

function createRuntime(targetDb = db): BotWorkRuntime {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local failed workers with no terminals read only the DB and an empty status snapshot.
  return {
    parts: {
      orchestration: {
        getOrchestrationDb: () => targetDb,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null }
    }
  } as unknown as BotWorkRuntime
}

describe('batched bot linked-worker reads & cache isolation contract', () => {
  it('reads 20 multi-hop linked workers in O(1) SQL queries instead of N+1 point lookups', async () => {
    const refs: string[] = []
    for (let i = 0; i < 20; i += 1) {
      const chain = createWorkerChain(3)
      refs.push(chain[0])
    }
    const runtime = createRuntime()
    const origPrepare = db.db.prepare.bind(db.db)
    let prepareCalls = 0
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      prepareCalls += 1
      return origPrepare(sql)
    })
    const result = await botWorkWorkersRead.readWorkers(runtime, refs)
    spy.mockRestore()

    expect(result.size).toBe(20)
    // N+1 ran ~15 statements per 3-hop chain (~300 here); batched reads use <= 25 regardless of size.
    expect(prepareCalls).toBeLessThanOrEqual(25)
  })

  it('blocks stale admission when a write arrives between readStates() return and deferred keep()', async () => {
    vi.useFakeTimers()
    const settled = createWorkerChain(1)[0]
    const taskId = db.dispatches.getDispatchContextById(settled)!.task_id
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'old report', body: null }), taskId)

    const cache = new LinkedWorkerStates(createRuntime())
    const first = await cache.readStates([settled])
    expect(first.states.get(settled)?.report?.subject).toBe('old report')

    // Late write lands AFTER readStates() returned and BEFORE keep() runs.
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run(JSON.stringify({ subject: 'new report', body: null }), taskId)
    cache.noteWrite([settled])

    first.keep()
    await vi.runAllTimersAsync()

    const second = await cache.readStates([settled])
    expect(second.states.get(settled)?.report?.subject).toBe('new report')
  })

  it('bounds warm and refreshed BotItemLinkJoin.readWorkers I/O at scale', async () => {
    vi.useFakeTimers()
    const io = countIo()
    try {
      io.spy('rpc', orchestrationReader(), 'read')
      const seedCached = async (size: number, withFollowUp: boolean) => {
        const localDb = new OrchestrationDb(':memory:')
        const refs = Array.from({ length: size }, () => createWorkerChain(1, localDb)[0])
        const join = new BotItemLinkJoin(createRuntime(localDb), () => ({ pr: {}, issue: {} }))
        const cold = await join.readWorkers([...refs, refs[0]])
        expect(cold.size).toBe(size)
        await vi.runAllTimersAsync()
        let followUpId: string | undefined
        if (withFollowUp) {
          const task = localDb.tasks.createTask({ runId: 'run_legacy_local', spec: 'Follow-up' })
          const { dispatch: followUp } = localDb.workerStarts.createStartingWorkerDispatch({
            creator: { kind: 'system' },
            maxDepth: 50,
            taskId: task.id,
            followUpOf: refs[0],
            startOptions: { agent: 'codex' }
          })
          localDb.dispatchCompletion.failDispatch(followUp.id, 'exit follow-up', {
            workerProcessExited: true
          })
          join.workersWritten([refs[0]])
          followUpId = followUp.id
        }
        io.spy('sql', localDb.db, 'prepare')
        return { localDb, refs, join, followUpId }
      }
      const cleanup = (state: { localDb: OrchestrationDb }) => {
        state.localDb.close()
      }

      await expectIoAtScale(
        (size) => seedCached(size, false),
        async ({ join, refs }, size) => {
          const warm = await join.readWorkers(refs)
          await vi.runAllTimersAsync()
          expect(warm.size).toBe(size)
          expect(warm.get(refs[0])?.state).toBe('failed')
        },
        { n: 10, io, ceiling: { sql: 9, rpc: 0, fs: 0 }, cleanup }
      )

      await expectIoAtScale(
        (size) => seedCached(size, true),
        async ({ join, refs, followUpId }, size) => {
          const refreshed = await join.readWorkers(refs)
          await vi.runAllTimersAsync()
          expect(refreshed.size).toBe(size)
          expect(refreshed.get(refs[0])?.dispatchId).toBe(followUpId)
        },
        { n: 10, io, ceiling: { sql: 29, rpc: 4, fs: 0 }, cleanup }
      )
    } finally {
      io.restore()
    }
  })

  it('skips showManagedTerminalWorkspace in listActive at scale', async () => {
    vi.useFakeTimers()
    const root = mkdtempSync(join(tmpdir(), 'bot-work-perf-pr-'))
    try {
      const repoDir = join(root, 'repo')
      mkdirSync(join(repoDir, '.git', 'refs', 'heads', 'feat'), { recursive: true })
      writeFileSync(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      const addWorktree = (name: string, branch: string, sha: string): string => {
        const wtDir = join(root, name)
        const adminDir = join(repoDir, '.git', 'worktrees', name)
        mkdirSync(wtDir, { recursive: true })
        mkdirSync(adminDir, { recursive: true })
        writeFileSync(join(repoDir, '.git', 'refs', 'heads', ...branch.split('/')), `${sha}\n`)
        writeFileSync(join(adminDir, 'HEAD'), `ref: refs/heads/${branch}\n`)
        writeFileSync(join(adminDir, 'commondir'), '../..\n')
        writeFileSync(join(wtDir, '.git'), `gitdir: ${adminDir}\n`)
        return wtDir
      }
      const wtDoneDir = addWorktree('wt-done', 'feat/done', '1'.repeat(40))
      const wtRunDir = addWorktree('wt-run', 'feat/run', '2'.repeat(40))
      const repo = makeRepo({ id: 'repo-1', path: repoDir })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspaceReader reads only repo, PR cache, and meta lookups.
      const linkStore = {
        getRepos: () => [repo],
        getGitHubCache: () => ({
          pr: {
            'repo-1::feat/done': {
              data: {
                number: 42,
                url: 'https://github.com/example/repo/pull/42',
                state: 'open',
                checksStatus: 'success',
                reviewDecision: null,
                headSha: '1'.repeat(40)
              },
              fetchedAt: 1
            },
            'repo-1::feat/run': {
              data: {
                number: 43,
                url: 'https://github.com/example/repo/pull/43',
                state: 'draft',
                checksStatus: 'pending',
                reviewDecision: null,
                headSha: '2'.repeat(40)
              },
              fetchedAt: 1
            }
          },
          issue: {}
        }),
        peekWorktreeMetaForHost: () => undefined,
        getAllWorktreeMetaForHost: () => ({})
      } as unknown as BotWorkLinkStore

      for (const size of [10, 100]) {
        const workStore = BotWorkStore.open(':memory:')
        try {
          let showWorkspaceCalls = 0
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local workspaceReader reads only showManagedTerminalWorkspace and linkStore.
          const runtime = {
            showManagedTerminalWorkspace: async () => {
              showWorkspaceCalls += 1
              return {
                displayName: 'full-meta',
                branch: 'feat/done',
                head: '1'.repeat(40),
                linkedPR: null,
                suppressedGitHubPR: null
              }
            },
            linkStore: () => linkStore
          } as unknown as BotWorkRuntime
          const workerById = new Map<string, BotWorkWorker>()
          for (let i = 0; i < size; i += 1) {
            const id = `d-${i}`
            const completed = i % 2 === 0
            workStore.makeCurrent({
              botId: 'bot-1',
              address: { source: 'slack', externalId: `T1:C1:${i}` },
              taskId: `task-${id}`,
              dispatchId: id,
              host: 'local'
            })
            workerById.set(id, {
              dispatchId: id,
              taskId: `task-${id}`,
              title: `work ${id}`,
              agent: 'codex',
              state: completed ? 'completed' : 'working',
              stopped: false,
              startFailed: false,
              host: 'local',
              hostName: null,
              worktreeId: `repo-1::${completed ? wtDoneDir : wtRunDir}`,
              startedAt: 1,
              settledAt: completed ? 2 : null
            })
          }
          const remote = inProcessBotWork(() => workStore)
          const record = new BotWorkRecord({
            store: () => remote,
            workers: async (ids) => new Map(ids.map((id) => [id, workerById.get(id) ?? null])),
            workspaces: () => workspaceReader(runtime),
            conversationTitle: () => null,
            turnAddress: async () => null
          })

          const active = await record.listActive('bot-1')
          expect(active).toHaveLength(size)
          expect(showWorkspaceCalls, `listActive at size ${size}`).toBe(0)

          const listed = await record.list('bot-1')
          expect(listed).toHaveLength(size)
          expect(showWorkspaceCalls, `list at size ${size}`).toBe(2)
        } finally {
          workStore.dispose()
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('uses partial index idx_bot_work_superseded_dispatch for reopenSuperseded', () => {
    const root = mkdtempSync(join(tmpdir(), 'bot-work-perf-idx-'))
    const path = join(root, 'bot-work.sqlite')
    const store = BotWorkStore.open(path)
    try {
      const first = store.makeCurrent({
        botId: 'bot-1',
        address: { source: 'slack', externalId: 'T1:C1:1' },
        taskId: 'task-1',
        dispatchId: 'd-1',
        host: 'local'
      })!
      store.makeCurrent({
        botId: 'bot-1',
        address: { source: 'slack', externalId: 'T1:C1:1' },
        taskId: 'task-2',
        dispatchId: 'd-2',
        host: 'local'
      })
      store.close(first, 'superseded')

      const prepare = vi.spyOn(SyncDatabase.prototype, 'prepare')
      let reopenSql = ''
      try {
        expect(store.reopenSuperseded(['d-1'])).toBe(1)
        reopenSql = String(prepare.mock.calls.at(-1)?.[0])
      } finally {
        prepare.mockRestore()
      }

      const raw = new SyncDatabase(path)
      try {
        const plan = raw
          .prepare(`EXPLAIN QUERY PLAN ${reopenSql}`)
          .all(JSON.stringify(['d-1']))
          .map((row) => String(row.detail ?? ''))
        const usesIndex =
          /SEARCH bot_work USING (?:COVERING )?INDEX idx_bot_work_superseded_dispatch\b/
        expect(plan.some((line) => usesIndex.test(line))).toBe(true)
        expect(plan.some((line) => /\bSCAN bot_work\b/.test(line))).toBe(false)
      } finally {
        raw.close()
      }
    } finally {
      store.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('bounds readFollowUpLineageIds SQL across reused terminal custody chains', async () => {
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          const localDb = new OrchestrationDb(':memory:')
          const createDispatch = (spec: string, followUpOf?: string): string => {
            const task = localDb.tasks.createTask({ runId: 'run_legacy_local', spec })
            return localDb.workerStarts.createStartingWorkerDispatch({
              creator: { kind: 'system' },
              maxDepth: 50,
              taskId: task.id,
              followUpOf,
              startOptions: { agent: 'codex' }
            }).dispatch.id
          }
          const rootBeforeTerminal = createDispatch('root-before-terminal')
          const ids: string[] = [createDispatch('terminal-0', rootBeforeTerminal)]
          const resource = localDb.workerTerminals.createWorkerTerminalResourceStatement({
            dispatchId: ids[0]!,
            worktreeId: null,
            terminalHandle: 'term-1',
            paneKey: 'pane-1',
            processIncarnation: '1',
            ownership: 'owned'
          })
          for (let i = 1; i <= size; i += 1) {
            const nextId = createDispatch(`terminal-${i}`)
            localDb.workerTerminals.transferWorkerTerminalResourceStatement({
              resourceId: resource.id,
              toDispatchId: nextId,
              terminalHandle: 'term-1',
              paneKey: 'pane-1',
              processIncarnation: '1',
              hostScope: null
            })
            ids.push(nextId)
          }
          io.spy('sql', localDb.db, 'prepare')
          return { localDb, head: ids[size]!, root: rootBeforeTerminal }
        },
        ({ localDb, head, root }, size) => {
          const lineage = readFollowUpLineageIds(localDb, [head])
          expect(lineage).toHaveLength(size + 2)
          expect(lineage).toContain(root)
        },
        {
          n: 10,
          io,
          ceiling: { sql: 5, rpc: 0, fs: 0 },
          cleanup: ({ localDb }) => {
            localDb.close()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})
