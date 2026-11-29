import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatBotWorkList } from '../../shared/bots/bot-work-list'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { newBotRecord } from './bot-new-record'
import {
  countActiveBotWorkers,
  countActiveWorkersByBot,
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

    // 1. Direct start from a chat inside the Bot's home folder.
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
        workspaceId: bot.folderWorkspaceId!
      },
      runId: run.id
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

    // 2. Nested helper started by that worker (now running in an unrelated project workspace).
    const helperPolicy = resolveBotWorkerConcurrencyPolicy(runtime, db, {
      creator: { kind: 'session', orcaSessionId: unrelatedWorkerSession },
      creatorDispatchId: parent.dispatch.id,
      runId: run.id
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
})
