import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readFollowUpLineageIds } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import { prepareWorkerStartCard } from '../../runtime/orchestration/workers/launch/worker-start-card'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_WORK_METHODS } from '../../runtime/rpc/methods/bots/work/bots-work'
import SyncDatabase from '../../sqlite/sync-database'
import { BotWorkRecord, type BotWorkWorker } from './bot-work-record'
import { botWorkStoreFile } from './bot-work-ops'
import { workspaceReader, type BotWorkRuntime } from './bot-work-runtime'
import { prepareBotWorkerStart } from './bot-work-start'
import { makeRepo } from '../../persistence/persistence-test-harness'
import {
  isLocalWorkspaceGone,
  readLocalWorkspaceMeta,
  type BotWorkLinkStore
} from './bot-work-local-workspace'
import { botWorkTurnNote } from './bot-work-turn-note'
import { workerBotWork } from './bot-work-worker.test-fixture'

const THREAD = { source: 'slack', externalId: 'T1:C1:1.0' } as const
const BOT: Pick<Bot, 'id' | 'folderWorkspaceId'> = {
  id: 'bot-1',
  folderWorkspaceId: 'folder-1'
}
const BOT_HOME = folderWorkspaceKey(BOT.folderWorkspaceId)
const forgetMethod = BOT_WORK_METHODS.find(
  (method): method is Extract<(typeof BOT_WORK_METHODS)[number], { name: 'bots.work.forget' }> =>
    method.name === 'bots.work.forget'
)!

function worker(dispatchId: string): BotWorkWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    title: `work ${dispatchId}`,
    agent: 'claude',
    state: dispatchId === 'd-done' ? 'completed' : 'working',
    stopped: false,
    startFailed: false,
    host: 'local',
    hostName: null,
    worktreeId: `repo-1::/work/${dispatchId}`,
    startedAt: 1,
    settledAt: null
  }
}

describe('the work record through the bots DB worker', () => {
  const dirs: string[] = []
  const opened: { dispose: () => void }[] = []
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    for (const store of opened.splice(0)) {
      store.dispose()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function storePath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'bot-work-parity-'))
    dirs.push(dir)
    return botWorkStoreFile(dir)
  }

  function setupForgetRig() {
    const work = workerBotWork(storePath())
    opened.push(work)
    const conversations = new Map([
      ['home-1', { location: { workspaceId: BOT_HOME } }],
      ['side-2', { location: { workspaceId: BOT_HOME } }],
      ['other-chat', { location: { workspaceId: 'repo-1::/work/other' } }]
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only deps.store.getConversation(sessionId).location.workspaceId.
    setStructuredAgentSessionHost({
      deps: { store: { getConversation: (id: string) => conversations.get(id) } }
    } as unknown as StructuredAgentSessionHost)
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) => new Map(ids.map((id) => [id, worker(id)])),
      workspaces: () => async () => null,
      conversationTitle: () => null,
      turnAddress: async (sessionId, message) =>
        sessionId === 'home-1' && message.origin === 'connector'
          ? { botId: BOT.id, address: THREAD }
          : null
    })
    const recordStart = (sessionId: string, dispatchId: string) =>
      prepareBotWorkerStart(
        { bots: { list: () => [BOT] }, botWork: record, hostOf: () => 'local' },
        { sessionId, workspaceId: BOT_HOME }
      )({ taskId: `task-${dispatchId}`, dispatchId })
    const callForget = (callerSessionId: string, pairedDeviceId?: string) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.work.forget reads only pairedDeviceId, runtime.parts.bots.records.{assertEnabled,list}, and runtime.parts.bots.botWork.
      const context = {
        pairedDeviceId,
        runtime: {
          parts: {
            bots: {
              botWork: record,
              records: { assertEnabled: () => {}, list: () => [BOT] }
            }
          }
        }
      } as unknown as RpcContext
      return forgetMethod.handler({ callerSessionId }, context)
    }
    return { work, record, recordStart, callForget }
  }

  it('records every one of several starts for one conversation that land at once', async () => {
    const work = workerBotWork(storePath())
    opened.push(work)
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) => new Map(ids.map((id) => [id, worker(id)])),
      workspaces: () => async () => null,
      conversationTitle: () => null,
      turnAddress: async () => null
    })
    const ids = ['d-1', 'd-2', 'd-3', 'd-4']
    await Promise.all(
      ids.map((id) => record.started({ botId: 'bot-1', address: THREAD }, start(id)))
    )
    // A start the reads saw again records nothing more.
    await record.started({ botId: 'bot-1', address: THREAD }, start('d-2'))

    const rows = await work.store.liveRows('bot-1')
    expect(rows.map((row) => row.dispatchId).sort()).toEqual(ids)
    expect(rows.filter((row) => row.current)).toHaveLength(1)
  })

  it('forgets current and superseded rows for an in-app chat without touching sibling chats', async () => {
    const { work, recordStart, callForget } = setupForgetRig()
    await recordStart('home-1', 'd-1')
    await recordStart('home-1', 'd-2')
    await recordStart('side-2', 'd-other')

    expect(await callForget('home-1')).toEqual({ forgotten: true })
    expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId)).toEqual(['d-other'])
    expect(await callForget('home-1')).toEqual({ forgotten: false })
  })

  it('keeps connector and in-app work isolated on a linked Home Chat and ignores non-bot or paired callers', async () => {
    const { work, record, recordStart, callForget } = setupForgetRig()
    record.handedOver('home-1', { origin: 'connector' })
    await recordStart('home-1', 'd-slack')
    record.turnEnded('home-1')

    record.handedOver('home-1', {})
    await recordStart('home-1', 'd-app')
    record.turnEnded('home-1')

    record.handedOver('home-1', { origin: 'connector' })
    expect(await callForget('home-1')).toEqual({ forgotten: true })
    expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId)).toEqual(['d-app'])

    await recordStart('home-1', 'd-slack-2')
    record.turnEnded('home-1')

    record.handedOver('home-1', {})
    expect(await callForget('home-1')).toEqual({ forgotten: true })
    expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId)).toEqual(['d-slack-2'])
    record.turnEnded('home-1')

    await recordStart('side-2', 'd-side')
    expect(await callForget('other-chat')).toEqual({ forgotten: false })
    expect(await callForget('side-2', 'device-1')).toEqual({ forgotten: false })
    expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId).sort()).toEqual([
      'd-side',
      'd-slack-2'
    ])
  })

  it('closes superseded non-PR settled rows and keeps current, active, git rows', async () => {
    const path = storePath()
    const work = workerBotWork(path)
    opened.push(work)
    const entry = (id: string, overrides: Partial<BotWorkWorker>): [string, BotWorkWorker] => [
      id,
      { ...worker(id), ...overrides }
    ]
    const workerById = new Map<string, BotWorkWorker>([
      entry('d-sup-folder-done', { state: 'completed', worktreeId: BOT_HOME }),
      entry('d-sup-inst-fail', {
        state: 'failed',
        worktreeId: 'repo-1::/work/folder::workspace:11111111-1111-1111-1111-111111111111'
      }),
      entry('d-sup-null-done', { state: 'completed', worktreeId: null }),
      entry('d-sup-remote-done', { state: 'completed', host: 'env-1', worktreeId: null }),
      entry('d-sup-remote-fail', { state: 'failed', host: 'env-1', worktreeId: null }),
      entry('d-sup-folder-working', { state: 'working', worktreeId: BOT_HOME }),
      entry('d-sup-remote-working', { state: 'working', host: 'env-1', worktreeId: null }),
      entry('d-sup-remote-unknown', { state: 'unverifiable', host: 'env-1', worktreeId: null }),
      entry('d-sup-git-done', { state: 'completed' }),
      entry('d-sup-git-fail', { state: 'failed' }),
      entry('d-cur-folder-done', { state: 'completed', worktreeId: BOT_HOME }),
      entry('d-cur-remote-done', { state: 'completed', host: 'env-1', worktreeId: null })
    ])
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) => new Map(ids.map((id) => [id, workerById.get(id) ?? null])),
      workspaces: () => async () => null,
      conversationTitle: () => null,
      turnAddress: async () => null
    })
    const threadA = { botId: BOT.id, address: THREAD }
    const threadB = {
      botId: BOT.id,
      address: { source: 'slack', externalId: 'T1:C1:2.0' } as const
    }
    for (const id of [
      'd-sup-folder-done',
      'd-sup-inst-fail',
      'd-sup-null-done',
      'd-sup-remote-done',
      'd-sup-remote-fail',
      'd-sup-folder-working',
      'd-sup-remote-working',
      'd-sup-remote-unknown',
      'd-sup-git-done',
      'd-sup-git-fail',
      'd-cur-folder-done'
    ]) {
      await record.started(threadA, {
        taskId: `task-${id}`,
        dispatchId: id,
        host: workerById.get(id)!.host
      })
    }
    await record.started(threadB, {
      taskId: 'task-d-cur-remote-done',
      dispatchId: 'd-cur-remote-done',
      host: 'env-1'
    })

    const active = await record.listActive(BOT.id)
    expect(active.map((item) => item.dispatchId).sort()).toEqual([
      'd-sup-folder-working',
      'd-sup-remote-unknown',
      'd-sup-remote-working'
    ])
    const liveIds = (await work.store.liveRows(BOT.id)).map((row) => row.dispatchId).sort()
    expect(liveIds).toEqual([
      'd-cur-folder-done',
      'd-cur-remote-done',
      'd-sup-folder-working',
      'd-sup-git-done',
      'd-sup-git-fail',
      'd-sup-remote-unknown',
      'd-sup-remote-working'
    ])
    const raw = new SyncDatabase(path)
    try {
      const sql =
        'SELECT dispatch_id, close_reason FROM bot_work WHERE closed_at IS NOT NULL ORDER BY dispatch_id'
      expect(raw.prepare(sql).all()).toEqual([
        { dispatch_id: 'd-sup-folder-done', close_reason: 'superseded' },
        { dispatch_id: 'd-sup-inst-fail', close_reason: 'superseded' },
        { dispatch_id: 'd-sup-null-done', close_reason: 'superseded' },
        { dispatch_id: 'd-sup-remote-done', close_reason: 'superseded' },
        { dispatch_id: 'd-sup-remote-fail', close_reason: 'superseded' }
      ])
    } finally {
      raw.close()
    }
  })

  it('reads local PRs from git HEAD in listActive and closes deleted worktrees', async () => {
    const path = storePath()
    const work = workerBotWork(path)
    opened.push(work)
    const root = mkdtempSync(join(tmpdir(), 'bot-work-pr-only-'))
    dirs.push(root)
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
    const wtGoneDir = join(root, 'wt-gone')

    const repo = makeRepo({ id: 'repo-1', path: repoDir })
    const showWorkspace = async () => ({
      displayName: 'full-meta',
      branch: 'feat/done',
      head: '1'.repeat(40),
      linkedPR: null,
      suppressedGitHubPR: null
    })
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: local workspaceReader reads only showManagedTerminalWorkspace and linkStore.
    const runtime = {
      showManagedTerminalWorkspace: showWorkspace,
      linkStore: () => linkStore
    } as unknown as BotWorkRuntime
    const workerById = new Map<string, BotWorkWorker>([
      ['d-done', { ...worker('d-done'), state: 'completed', worktreeId: `repo-1::${wtDoneDir}` }],
      ['d-run', { ...worker('d-run'), state: 'working', worktreeId: `repo-1::${wtRunDir}` }],
      ['d-gone', { ...worker('d-gone'), state: 'completed', worktreeId: `repo-1::${wtGoneDir}` }]
    ])
    const record = new BotWorkRecord({
      store: () => work.store,
      workers: async (ids) => new Map(ids.map((id) => [id, workerById.get(id) ?? null])),
      workspaces: () => workspaceReader(runtime),
      conversationTitle: () => null,
      turnAddress: async () => null
    })
    for (const id of ['d-done', 'd-run', 'd-gone']) {
      await record.started({ botId: BOT.id, address: THREAD }, start(id))
    }

    const active = await record.listActive(BOT.id)
    expect(
      active
        .map((item) => ({
          dispatchId: item.dispatchId,
          prNumber: item.pr?.number ?? null,
          workspace: item.workspace
        }))
        .sort((a, b) => a.dispatchId.localeCompare(b.dispatchId))
    ).toEqual([
      { dispatchId: 'd-done', prNumber: 42, workspace: 'wt-done (feat/done)' },
      { dispatchId: 'd-run', prNumber: 43, workspace: 'wt-run (feat/run)' }
    ])
    expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId).sort()).toEqual([
      'd-done',
      'd-run'
    ])
    const raw = new SyncDatabase(path)
    try {
      const closed = raw
        .prepare('SELECT dispatch_id, close_reason FROM bot_work WHERE closed_at IS NOT NULL')
        .all()
      expect(closed).toEqual([{ dispatch_id: 'd-gone', close_reason: 'workspace_gone' }])
    } finally {
      raw.close()
    }

    const listed = await record.list(BOT.id)
    expect(listed.find((item) => item.dispatchId === 'd-done')?.workspace).toBe(
      'wt-done (full-meta)'
    )
  })

  it('reopens superseded rows on follow-ups without demoting current', async () => {
    const path = storePath()
    const work = workerBotWork(path)
    opened.push(work)
    const db = new OrchestrationDb(':memory:')
    try {
      vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (conn, read, args) => {
        if (read === 'followUpLineageIds' && 'dispatchIds' in args) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runs the real followUpLineageIds query in-memory.
          return readFollowUpLineageIds(conn, args.dispatchIds) as never
        }
        throw new Error(`Unexpected read: ${read}`)
      })
      const createDispatch = (spec: string, followUpOf?: string): string => {
        const task = db.tasks.createTask({ runId: 'run_legacy_local', spec })
        return db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 50,
          taskId: task.id,
          followUpOf,
          startOptions: { agent: 'codex' }
        }).dispatch.id
      }
      const dA0 = createDispatch('thread-a root')
      const dA1 = createDispatch('thread-a hop-1', dA0)
      const dACur = createDispatch('thread-a current')
      const dB0 = createDispatch('thread-b root')
      const dBCur = createDispatch('thread-b current')
      const threadB = { source: 'slack', externalId: 'T1:C1:2.0' } as const
      const sessionId = testOrcaSessionId('00000000-0000-4000-8000-000000000042')
      const workerById = new Map<string, BotWorkWorker>([
        [dA0, { ...worker(dA1), state: 'completed', worktreeId: BOT_HOME }],
        [dACur, { ...worker(dACur), state: 'completed', worktreeId: BOT_HOME }],
        [dB0, { ...worker(dB0), state: 'completed', worktreeId: BOT_HOME }],
        [dBCur, { ...worker(dBCur), state: 'completed', worktreeId: BOT_HOME }]
      ])
      let turnThread: { source: 'slack'; externalId: string } = THREAD
      const record = new BotWorkRecord({
        store: () => work.store,
        workers: async (ids) => new Map(ids.map((id) => [id, workerById.get(id) ?? null])),
        workspaces: () => async () => null,
        conversationTitle: () => null,
        turnAddress: async () => ({ botId: BOT.id, address: turnThread })
      })
      await record.started({ botId: BOT.id, address: THREAD }, start(dA0))
      await record.started({ botId: BOT.id, address: THREAD }, start(dACur))
      await record.started({ botId: BOT.id, address: threadB }, start(dB0))
      await record.started({ botId: BOT.id, address: threadB }, start(dBCur))
      // Retires both superseded folder rows (dA0 and dB0) with close_reason = 'superseded'.
      expect(await record.listActive(BOT.id)).toEqual([])
      expect((await work.store.liveRows(BOT.id)).map((row) => row.dispatchId).sort()).toEqual(
        [dACur, dBCur].sort()
      )

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareWorkerStartCard reads only bots.records, bots.botWork, and orchestration.getOrchestrationDb.
      const runtime = {
        parts: {
          bots: { records: { list: () => [BOT] }, botWork: record },
          orchestration: { getOrchestrationDb: () => db }
        }
      } as unknown as OrcaRuntimeService
      const caller = {
        address: formatOrcaSessionAddress(sessionId),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: sessionId,
        sessionId,
        workspaceId: BOT_HOME
      }

      // 1) Open-terminal/chat follow-up (reusedTerminal: true) on multi-hop lineage dA0 -> dA1 -> dA2.
      const dA2 = createDispatch('thread-a hop-2', dA1)
      workerById.set(dA0, { ...worker(dA2), state: 'working', worktreeId: BOT_HOME })
      const cardA = await prepareWorkerStartCard(runtime, caller)
      cardA({
        ready: true,
        reusedTerminal: true,
        dispatchId: dA2,
        taskId: `task-${dA2}`,
        workerAddress: 'term_a',
        task: 'thread-a hop-2',
        followUp: { of: dA1, reopened: false }
      })
      await vi.waitFor(async () => {
        expect((await record.listActive(BOT.id)).map((item) => item.dispatchId)).toEqual([dA2])
      })
      expect((await work.store.live(BOT.id, THREAD))?.dispatchId).toBe(dACur)

      // 2) Reopened/fresh-terminal follow-up (reusedTerminal: false) reopens dB0 before started().
      const startedSpy = vi.spyOn(record, 'started')
      turnThread = threadB
      record.handedOver(sessionId, { origin: 'connector' })
      const dB1 = createDispatch('thread-b reopen', dB0)
      workerById.set(dB0, { ...worker(dB1), state: 'working', worktreeId: BOT_HOME })
      const cardB = await prepareWorkerStartCard(runtime, caller)
      cardB({
        ready: true,
        reusedTerminal: false,
        dispatchId: dB1,
        taskId: `task-${dB1}`,
        workerAddress: 'term_b',
        task: 'thread-b reopen',
        followUp: { of: dB0, reopened: true }
      })
      await vi.waitFor(() => expect(startedSpy).toHaveBeenCalledTimes(1))
      await startedSpy.mock.results[0]!.value
      expect((await work.store.live(BOT.id, threadB))?.dispatchId).toBe(dBCur)
      expect((await work.store.addressRows(BOT.id, threadB)).map((row) => row.dispatchId)).toEqual([
        dBCur,
        dB0
      ])
      expect((await record.listActive(BOT.id)).map((item) => item.dispatchId).sort()).toEqual(
        [dA2, dB1].sort()
      )

      // 3) >100-hop follow-up chain still reaches the root row without demoting current.
      const threadLong = { source: 'slack', externalId: 'T1:C1:long' } as const
      let longHead = createDispatch('long-root')
      const longRoot = longHead
      for (let hop = 1; hop <= 104; hop += 1) {
        longHead = createDispatch(`long-hop-${hop}`, longHead)
      }
      const longCur = createDispatch('long-current')
      workerById.set(longRoot, { ...worker(longHead), state: 'completed', worktreeId: BOT_HOME })
      workerById.set(longCur, { ...worker(longCur), state: 'completed', worktreeId: BOT_HOME })
      await record.started({ botId: BOT.id, address: threadLong }, start(longRoot))
      await record.started({ botId: BOT.id, address: threadLong }, start(longCur))
      await record.listActive(BOT.id)
      expect(
        (await work.store.addressRows(BOT.id, threadLong)).map((row) => row.dispatchId)
      ).toEqual([longCur])

      startedSpy.mockClear()
      turnThread = threadLong
      record.handedOver(sessionId, { origin: 'connector' })
      const longNext = createDispatch('long-hop-105', longHead)
      workerById.set(longRoot, { ...worker(longNext), state: 'working', worktreeId: BOT_HOME })
      const cardLong = await prepareWorkerStartCard(runtime, caller)
      cardLong({
        ready: true,
        reusedTerminal: false,
        dispatchId: longNext,
        taskId: `task-${longNext}`,
        workerAddress: 'term_long',
        task: 'long-hop-105',
        followUp: { of: longHead, reopened: true }
      })
      await vi.waitFor(() => expect(startedSpy).toHaveBeenCalledTimes(1))
      await startedSpy.mock.results[0]!.value
      startedSpy.mockRestore()
      expect((await work.store.live(BOT.id, threadLong))?.dispatchId).toBe(longCur)
      expect(
        (await work.store.addressRows(BOT.id, threadLong)).map((row) => row.dispatchId)
      ).toEqual([longCur, longRoot])

      // 4) forget() blocks reopening already-retired superseded rows only for that conversation.
      const threadForget = { source: 'slack', externalId: 'T1:C1:forget' } as const
      const threadKeep = { source: 'slack', externalId: 'T1:C1:keep' } as const
      const dForget0 = createDispatch('forget-old')
      const dForgetCur = createDispatch('forget-cur')
      const dKeep0 = createDispatch('keep-old')
      const dKeepCur = createDispatch('keep-cur')
      for (const id of [dForget0, dForgetCur, dKeep0, dKeepCur]) {
        workerById.set(id, { ...worker(id), state: 'completed', worktreeId: BOT_HOME })
      }
      await record.started({ botId: BOT.id, address: threadForget }, start(dForget0))
      await record.started({ botId: BOT.id, address: threadForget }, start(dForgetCur))
      await record.started({ botId: BOT.id, address: threadKeep }, start(dKeep0))
      await record.started({ botId: BOT.id, address: threadKeep }, start(dKeepCur))
      await record.listActive(BOT.id)

      turnThread = threadForget
      record.handedOver(sessionId, { origin: 'connector' })
      expect(await record.forget(sessionId)).toBe(true)
      expect(await record.forget(sessionId)).toBe(false)
      expect(await record.reopenSuperseded([dForget0])).toBe(0)
      expect(await record.reopenSuperseded([dKeep0])).toBe(1)

      // 5) Rows closed for non-superseded reasons never reopen.
      const reasons = [
        'task_gone',
        'stopped',
        'workspace_gone',
        'owner_reset',
        'start_failed'
      ] as const
      const otherIds: string[] = []
      for (const reason of reasons) {
        const id = `d-closed-${reason}`
        const addr = { source: 'slack', externalId: `T1:C1:${reason}` } as const
        const row = await work.store.makeCurrent({ botId: BOT.id, address: addr, ...start(id) })
        await work.store.makeCurrent({ botId: BOT.id, address: addr, ...start(`${id}-cur`) })
        await work.store.close(row!, reason)
        otherIds.push(id)
      }
      expect(await record.reopenSuperseded(otherIds)).toBe(0)
      const remainingLive = new Set((await work.store.liveRows(BOT.id)).map((r) => r.dispatchId))
      for (const id of otherIds) {
        expect(remainingLive.has(id)).toBe(false)
      }
    } finally {
      db.close()
    }
  })

  it('keeps a continued row live when a follow-up races a superseded close', async () => {
    const path = storePath()
    const work = workerBotWork(path)
    opened.push(work)
    const db = new OrchestrationDb(':memory:')
    try {
      vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (conn, read, args) => {
        if (read === 'followUpLineageIds' && 'dispatchIds' in args) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runs the real followUpLineageIds query in-memory.
          return readFollowUpLineageIds(conn, args.dispatchIds) as never
        }
        throw new Error(`Unexpected read: ${read}`)
      })
      const createDispatch = (spec: string, followUpOf?: string): string => {
        const task = db.tasks.createTask({ runId: 'run_legacy_local', spec })
        return db.workerStarts.createStartingWorkerDispatch({
          creator: { kind: 'system' },
          maxDepth: 50,
          taskId: task.id,
          followUpOf,
          startOptions: { agent: 'codex' }
        }).dispatch.id
      }
      const dRace0 = createDispatch('race root')
      const dRaceCur = createDispatch('race current')
      const dOther0 = createDispatch('other root')
      const dOtherCur = createDispatch('other current')
      const threadOther = { source: 'slack', externalId: 'T1:C1:other' } as const
      const sessionId = testOrcaSessionId('00000000-0000-4000-8000-000000000043')
      const workerById = new Map<string, BotWorkWorker>([
        [dRace0, { ...worker(dRace0), state: 'completed', worktreeId: BOT_HOME }],
        [dRaceCur, { ...worker(dRaceCur), state: 'completed', worktreeId: BOT_HOME }],
        [dOther0, { ...worker(dOther0), state: 'completed', worktreeId: BOT_HOME }],
        [dOtherCur, { ...worker(dOtherCur), state: 'completed', worktreeId: BOT_HOME }]
      ])
      let raceHook: (() => void) | null = null
      const record = new BotWorkRecord({
        store: () => work.store,
        workers: async (ids) => {
          const snapshot = new Map(ids.map((id) => [id, workerById.get(id) ?? null]))
          const trigger = raceHook
          raceHook = null
          trigger?.()
          return snapshot
        },
        workspaces: () => async () => null,
        conversationTitle: () => null,
        turnAddress: async () => ({ botId: BOT.id, address: THREAD })
      })
      await record.started({ botId: BOT.id, address: THREAD }, start(dRace0))
      await record.started({ botId: BOT.id, address: THREAD }, start(dRaceCur))
      await record.started({ botId: BOT.id, address: threadOther }, start(dOther0))
      await record.started({ botId: BOT.id, address: threadOther }, start(dOtherCur))

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prepareWorkerStartCard reads only bots.records, bots.botWork, and orchestration.getOrchestrationDb.
      const runtime = {
        parts: {
          bots: { records: { list: () => [BOT] }, botWork: record },
          orchestration: { getOrchestrationDb: () => db }
        }
      } as unknown as OrcaRuntimeService
      const cardRace = await prepareWorkerStartCard(runtime, {
        address: formatOrcaSessionAddress(sessionId),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: sessionId,
        sessionId,
        workspaceId: BOT_HOME
      })
      let followUpId = ''
      raceHook = () => {
        followUpId = createDispatch('race follow-up', dRace0)
        workerById.set(dRace0, { ...worker(followUpId), state: 'working', worktreeId: BOT_HOME })
        cardRace({
          ready: true,
          reusedTerminal: true,
          dispatchId: followUpId,
          taskId: `task-${followUpId}`,
          workerAddress: 'term_race',
          task: 'race follow-up',
          followUp: { of: dRace0, reopened: false }
        })
      }

      await record.listActive(BOT.id)
      await vi.waitFor(async () => {
        expect((await record.listActive(BOT.id)).map((i) => i.dispatchId)).toEqual([followUpId])
      })
      expect((await work.store.live(BOT.id, THREAD))?.dispatchId).toBe(dRaceCur)
      expect((await work.store.addressRows(BOT.id, THREAD)).map((row) => row.dispatchId)).toEqual([
        dRaceCur,
        dRace0
      ])
      expect(
        (await work.store.addressRows(BOT.id, threadOther)).map((row) => row.dispatchId)
      ).toEqual([dOtherCur])

      // Once the continued worker settles without a follow-up, the next refresh retires it.
      workerById.set(dRace0, { ...worker(followUpId), state: 'completed', worktreeId: BOT_HOME })
      expect(await record.listActive(BOT.id)).toEqual([])
      expect((await work.store.addressRows(BOT.id, THREAD)).map((row) => row.dispatchId)).toEqual([
        dRaceCur
      ])
    } finally {
      db.close()
    }
  })
})

function start(dispatchId: string) {
  return { taskId: `task-${dispatchId}`, dispatchId, host: 'local' as const }
}

// A worker waiting on its question reads as idle; editing in its workspace would collide with it.
it.each(['local', 'env-1'] as const)(
  'leaves the workspace to an idle worker whose dispatch is open: %s',
  (host) => {
    const row = {
      ...start('d-open'),
      rowId: 'row-1',
      generation: 1,
      host,
      botId: BOT.id,
      address: THREAD,
      current: true,
      askedInApp: true,
      createdAt: 1,
      closedAt: null,
      closeReason: null
    }
    const note = (state: BotWorkWorker['state']) =>
      botWorkTurnNote(
        { row, worker: { ...worker('d-open'), host, idle: true, state }, workspace: null },
        'orca',
        { codeWork: 'self', questions: 'needs-you' }
      )
    expect(note('working')).toContain('orca orchestration send --to dispatch:d-open')
    expect(note('completed')).not.toContain('orchestration send')
  }
)

it('keeps the folder in a work row after a pull request was checked out there', async () => {
  const read = (displayName: string, branch: string) =>
    readLocalWorkspaceMeta(
      async () => ({ displayName, branch, head: 'abc', linkedPR: null, suppressedGitHubPR: null }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read touches only the PR cache.
      { getGitHubCache: () => ({ pr: {}, issue: {} }) } as unknown as BotWorkLinkStore,
      makeRepo({ id: 'repo-1', path: '/work/sample-app' }),
      'repo-1::/work/maple-harbor',
      new Map()
    )
  expect((await read('maple-harbor', 'maple-harbor')).name).toBe('maple-harbor')
  // A detached HEAD is labelled with the project's name.
  expect((await read('sample-app', '')).name).toBe('maple-harbor (sample-app)')
  expect((await read('', '')).name).toBe('maple-harbor')
  expect((await read('fix/login', 'fix/login')).name).toBe('maple-harbor (fix/login)')
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps work listed when the worktree parent denies access',
  async () => {
    const repo = makeRepo({ path: tmpdir() })
    const parent = mkdtempSync(join(tmpdir(), 'bot-work-parity-'))
    try {
      const worktreePath = mkdtempSync(join(parent, 'worktree-'))
      chmodSync(parent, 0)
      await expect(access(worktreePath)).rejects.toMatchObject({ code: 'EACCES' })
      await expect(isLocalWorkspaceGone(repo, { worktreePath }, new Map())).resolves.toBe(false)
    } finally {
      chmodSync(parent, 0o700)
      rmSync(parent, { recursive: true, force: true })
    }
  }
)
