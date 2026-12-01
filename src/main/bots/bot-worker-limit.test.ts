import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatBotWorkList } from '../../shared/bots/bot-work-list'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { peerCoordinatorCaller } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { BOT_WORKER_LIMIT_REACHED_CODE } from '../runtime/orchestration/db/worker-dispatch/bot-worker-concurrency'
import { newBotRecord } from './bot-new-record'
import {
  countActiveBotWorkers,
  countActiveWorkersByBot,
  peerBotScopeId,
  resolveBotWorkerConcurrencyPolicy
} from './bot-worker-limit'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

function createDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-limit-attr-'))
  tempDirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  openDbs.push(db)
  return db
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  const base = newBotRecord(
    {
      name: overrides.name ?? 'Reviewer',
      agent: overrides.agent ?? 'codex',
      maxConcurrentWorkers: overrides.maxConcurrentWorkers
    },
    1_700_000_000_000
  )
  return {
    ...base,
    id: 'bot_1',
    folder: 'reviewer',
    folderWorkspaceId: 'ws_bot_home_1',
    chatSessionId: 'bot-main-1',
    ...overrides
  }
}

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Bot maxConcurrentWorkers persistence and attribution', () => {
  it('validates positive integers on BotSchema and degrades malformed values to undefined', () => {
    const base = makeBot({ maxConcurrentWorkers: 3 })
    expect(BotSchema.parse(base).maxConcurrentWorkers).toBe(3)

    const unset = BotSchema.parse({ ...base, maxConcurrentWorkers: undefined })
    expect(unset.maxConcurrentWorkers).toBeUndefined()

    for (const invalid of [0, -2, 1.5, '3', null]) {
      const parsed = BotSchema.parse({ ...base, maxConcurrentWorkers: invalid })
      expect(parsed.maxConcurrentWorkers).toBeUndefined()
    }
  })

  it('sets, updates, and clears maxConcurrentWorkers through applyBotUpdates', () => {
    const initial = makeBot()
    expect(initial.maxConcurrentWorkers).toBeUndefined()

    const limited = applyBotUpdates(initial, { maxConcurrentWorkers: 4 })
    expect(limited.maxConcurrentWorkers).toBe(4)

    const lowered = applyBotUpdates(limited, { maxConcurrentWorkers: 2 })
    expect(lowered.maxConcurrentWorkers).toBe(2)

    const cleared = applyBotUpdates(lowered, { maxConcurrentWorkers: null })
    expect(cleared.maxConcurrentWorkers).toBeUndefined()
  })

  it('attributes nested helpers, direct chats, and Run-level starts to the same stable Bot id', () => {
    const db = createDb()
    const botChatSession = testOrcaSessionId('00000000-0000-4000-8000-00000000b071')
    const bot = makeBot({ maxConcurrentWorkers: 2, chatSessionId: botChatSession })
    const runtime = {
      bots: { list: () => [bot] },
      getOrchestrationDb: () => db,
      getOrchestrationDispatchAuthority: (handle: string) =>
        handle === 'term-bot-home'
          ? {
              paneKey: 'pane:home',
              processIncarnation: 'inc-home',
              launchTokenHash: null,
              worktreeId: bot.folderWorkspaceId
            }
          : null
    }

    const run = db.createRun({
      objective: 'bot-run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: botChatSession
    })

    // 1. Direct start from a chat inside the Bot's home folder (tested without runId fallback).
    const otherChatSession = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
    const unrelatedWorkerSession = testOrcaSessionId('00000000-0000-4000-8000-000000000002')
    const directPolicy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator: { kind: 'session', orcaSessionId: otherChatSession },
      callerSession: {
        address: formatOrcaSessionAddress(otherChatSession),
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: otherChatSession,
        sessionId: otherChatSession,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId!)
      }
    })
    expect(directPolicy?.botId).toBe(bot.id)
    expect(directPolicy?.limit).toBe(2)

    const parent = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'parent worker in another project',
      creator: { kind: 'session', orcaSessionId: otherChatSession },
      maxDepth: 2,
      startOptions: {
        worktree: 'new',
        mode: { kind: 'structured-chat' },
        resolvedWorktreeId: null,
        name: null,
        repo: 'other-repo',
        baseBranch: null,
        terminal: null,
        agent: 'codex',
        launch: { agent: 'codex', mode: { kind: 'structured-chat' }, source: 'default' },
        timeoutMs: 60_000,
        setup: 'run',
        setupSource: 'orchestration_default'
      },
      runtimeEpoch: 'epoch-1',
      botConcurrency: directPolicy
    })

    // 2. Nested helper started by that worker (tested without runId fallback).
    const helperPolicy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator: { kind: 'session', orcaSessionId: unrelatedWorkerSession },
      creatorDispatchId: parent.dispatch.id
    })
    expect(helperPolicy?.botId).toBe(bot.id)
    expect(helperPolicy?.limit).toBe(2)

    // 3. Run-level CLI start without caller workspace still resolves via Run coordinator.
    const runPolicy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator: { kind: 'system' },
      runId: run.id
    })
    expect(runPolicy?.botId).toBe(bot.id)
    expect(countActiveBotWorkers(runtime, bot.id)).toBe(1)
  })

  it('formats active worker count and configured limit in bot work list output', () => {
    expect(
      formatBotWorkList(
        { items: [], workerConcurrency: { active: 2, limit: 3 } },
        1_700_000_000_000
      )
    ).toBe('Workers: 2/3 active\nNo work started by this bot.')

    expect(
      formatBotWorkList(
        { items: [], workerConcurrency: { active: 3, limit: 3 } },
        1_700_000_000_000
      )
    ).toBe('Workers: 3/3 active (limit reached)\nNo work started by this bot.')

    expect(
      formatBotWorkList(
        { items: [], workerConcurrency: { active: 1, limit: null } },
        1_700_000_000_000
      )
    ).toBe('Workers: 1 active (unlimited)\nNo work started by this bot.')

    expect(formatBotWorkList({ items: [] }, 1_700_000_000_000)).toBe('No work started by this bot.')
  })

  it('preserves explicit retained terminal authority for in-place follow-ups and counts all bots in one pass', () => {
    const db = createDb()
    const botAChat = testOrcaSessionId('00000000-0000-4000-8000-000000000010')
    const botA = makeBot({
      id: 'bot-a',
      name: 'Bot A',
      chatSessionId: botAChat,
      maxConcurrentWorkers: 1
    })
    const botB = makeBot({ id: 'bot-b', name: 'Bot B', maxConcurrentWorkers: 2 })
    const runtime = {
      bots: { list: () => [botA, botB] },
      getOrchestrationDb: () => db
    }
    const run = db.createRun({
      objective: 'retained-policy-run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: botAChat
    })
    const retainedAuthority = {
      terminalHandle: 'chat-worker-1',
      paneKey: 'structured:chat-worker-1',
      processIncarnation: 'inc-1',
      hostScope: 'local'
    }
    const policy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator: { kind: 'session', orcaSessionId: botAChat },
      runId: run.id,
      reuseTerminal: retainedAuthority
    })
    expect(policy?.botId).toBe(botA.id)
    expect(policy?.reuseTerminal).toEqual(retainedAuthority)

    db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: botAChat },
      maxDepth: 2,
      taskRunId: run.id,
      taskSpec: 'bot a active worker',
      startOptions: { mode: 'test' },
      botConcurrency: policy
    })
    expect(countActiveWorkersByBot(runtime)).toEqual({
      'bot-a': 1,
      'bot-b': 0
    })
  })

  it('enforces propagated Bot concurrency limits on paired servers without the local Bot record, including nested remote helpers', () => {
    const db = createDb()
    // Paired server has no local Bot records at all.
    const pairedRuntime = {
      bots: { list: () => [] },
      getOrchestrationDb: () => db
    }
    const peerRun = db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run-home-1',
        conversationId: 'peerconv_11111111-1111-4111-8111-111111111111',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Alpha', limit: 2 }
      }
    })
    const expectedScope = peerBotScopeId('fp-home-desktop', 'bot-alpha')

    // 1. Initial worker started via the paired peer call carries the scoped peer Bot policy.
    const initialPolicy = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'system' },
      callerSession: peerCoordinatorCaller(peerRun),
      runId: peerRun.run_id
    })
    expect(initialPolicy?.botId).toBe(expectedScope)
    expect(initialPolicy?.botLabel).toBe('Alpha')
    expect(initialPolicy?.limit).toBe(2)

    const remoteWorker = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskRunId: peerRun.run_id,
      taskSpec: 'remote worker on paired server',
      startOptions: { mode: 'test' },
      botConcurrency: initialPolicy
    })
    expect(remoteWorker.dispatch.bot_id).toBe(expectedScope)

    // 2. Nested helper spawned locally on the paired server inherits the same peer Bot limit.
    const helperSession = testOrcaSessionId('00000000-0000-4000-8000-000000000099')
    const helperPolicy = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'session', orcaSessionId: helperSession },
      creatorDispatchId: remoteWorker.dispatch.id,
      runId: peerRun.run_id
    })
    expect(helperPolicy?.botId).toBe(expectedScope)
    expect(helperPolicy?.limit).toBe(2)

    // First nested helper fills slot 2 of 2.
    db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: helperSession },
      maxDepth: 2,
      taskRunId: peerRun.run_id,
      taskSpec: 'remote helper 1',
      startOptions: { mode: 'test' },
      botConcurrency: helperPolicy
    })

    // Second nested helper exceeds the coordinating Bot's limit of 2 and is rejected.
    let rejected: unknown
    try {
      db.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: helperSession },
        maxDepth: 2,
        taskRunId: peerRun.run_id,
        taskSpec: 'remote helper 2 should be blocked',
        startOptions: { mode: 'test' },
        botConcurrency: helperPolicy
      })
    } catch (error) {
      rejected = error
    }
    expect(rejected).toBeInstanceOf(OrchestrationError)
    if (rejected instanceof OrchestrationError) {
      expect(rejected.code).toBe(BOT_WORKER_LIMIT_REACHED_CODE)
    }

    // Updating the Bot's limit on a later peer call refreshes existing open peer runs for that Bot.
    db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run-home-2',
        conversationId: 'peerconv_22222222-2222-4222-8222-222222222222',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Alpha Renamed', limit: 3, revision: 10 }
      }
    })
    const refreshedPolicy = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'session', orcaSessionId: helperSession },
      creatorDispatchId: remoteWorker.dispatch.id,
      runId: peerRun.run_id
    })
    expect(refreshedPolicy?.botLabel).toBe('Alpha Renamed')
    expect(refreshedPolicy?.limit).toBe(3)

    // Out-of-order stale revision cannot overwrite a newer peer Bot allowance.
    db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run-home-2',
        conversationId: 'peerconv_22222222-2222-4222-8222-222222222222',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Stale Label', limit: 99, revision: 5 }
      }
    })
    const afterStalePolicy = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'session', orcaSessionId: helperSession },
      creatorDispatchId: remoteWorker.dispatch.id,
      runId: peerRun.run_id
    })
    expect(afterStalePolicy?.botLabel).toBe('Alpha Renamed')
    expect(afterStalePolicy?.limit).toBe(3)

    // Propagated remaining quota of 0 (all slots occupied on Home or other servers) blocks new starts
    // even when a caller still holds an older policy snapshot (re-read inside reservation tx).
    db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run-home-2',
        conversationId: 'peerconv_22222222-2222-4222-8222-222222222222',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Alpha Renamed', limit: 0, revision: 11 }
      }
    })
    const zeroPolicy = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'session', orcaSessionId: helperSession },
      creatorDispatchId: remoteWorker.dispatch.id,
      runId: peerRun.run_id
    })
    expect(zeroPolicy?.limit).toBe(0)
    // An unversioned Bot allowance limit must NOT overwrite a newer versioned allowance (revision 11).
    db.admitPeerRun({
      peerFingerprint: 'fp-home-desktop',
      peerRun: {
        runId: 'run-home-2',
        conversationId: 'peerconv_22222222-2222-4222-8222-222222222222',
        label: 'Home Desktop',
        botConcurrency: { botId: 'bot-alpha', botLabel: 'Unversioned Stale', limit: 9 }
      }
    })
    const afterUnversioned = resolveBotWorkerConcurrencyPolicy(pairedRuntime, db, {
      creator: { kind: 'session', orcaSessionId: helperSession },
      creatorDispatchId: remoteWorker.dispatch.id,
      runId: peerRun.run_id
    })
    expect(afterUnversioned?.limit).toBe(0)
    expect(afterUnversioned?.botLabel).toBe('Alpha Renamed')

    for (const candidatePolicy of [zeroPolicy, refreshedPolicy]) {
      let zeroRejected: unknown
      try {
        db.createStartingWorkerDispatch({
          creator: { kind: 'session', orcaSessionId: helperSession },
          maxDepth: 2,
          taskRunId: peerRun.run_id,
          taskSpec: 'blocked at zero remaining quota',
          startOptions: { mode: 'test' },
          botConcurrency: candidatePolicy
        })
      } catch (error) {
        zeroRejected = error
      }
      expect(zeroRejected).toBeInstanceOf(OrchestrationError)
      if (zeroRejected instanceof OrchestrationError) {
        expect(zeroRejected.code).toBe(BOT_WORKER_LIMIT_REACHED_CODE)
      }
    }
  })

  it('preserves reuseTerminal when a slept terminal reports paneKey without processIncarnation', () => {
    const db = createDb()
    const bot = makeBot({ id: 'bot-slept', name: 'Slept Bot', maxConcurrentWorkers: 1 })
    const runtime = {
      bots: { list: () => [bot] },
      getOrchestrationDispatchAuthority: (handle: string) =>
        handle === 'term_slept_1'
          ? { paneKey: 'pane_slept_1', processIncarnation: null, hostScope: 'local' }
          : null
    }
    const policy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      botId: bot.id,
      creator: { kind: 'system' },
      reuseTerminalHandle: 'term_slept_1'
    })
    expect(policy?.reuseTerminal).toEqual({
      terminalHandle: 'term_slept_1',
      paneKey: 'pane_slept_1',
      processIncarnation: null,
      hostScope: 'local'
    })
  })
})
