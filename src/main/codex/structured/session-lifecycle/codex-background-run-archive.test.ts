import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { botHomes } from '../../../../shared/bots/bot-home-of'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { createStructuredAgentSessionOwnerProbe } from '../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import { LOOK_AROUND_PROMPT_OPENING } from '../../../bots/bot-look-around-prompt'
import { TIDY_UP_PROMPT_OPENING } from '../../../bots/bot-memory-tidy-up'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { CodexStructuredSessionAdapter } from './codex-structured-session-adapter'
import {
  attachCodexBackgroundRunArchive,
  isCodexBackgroundRun,
  type CodexBackgroundRunSources
} from './codex-background-run-archive'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.()
  }
})

/** Stub codex app-server speaking real stdio JSON-RPC against a temp CODEX_HOME. */
const STUB_CODEX_APP_SERVER_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const codexHome = process.env.CODEX_HOME;
const logPath = process.env.STUB_CODEX_LOG;
const failArchive = process.env.STUB_FAIL_ARCHIVE === '1';
const sessionsDay = path.join(codexHome, 'sessions', '2026', '12', '14');
const archivedDir = path.join(codexHome, 'archived_sessions');
fs.mkdirSync(sessionsDay, { recursive: true });
fs.mkdirSync(archivedDir, { recursive: true });

const loaded = new Map();
let nextThread = 1;
let nextTurn = 1;

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
const log = (entry) => { if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n'); };
const rolloutName = (id) => 'rollout-2026-12-14T10-00-00-' + id + '.jsonl';
const activeFile = (id) => path.join(sessionsDay, rolloutName(id));
const archivedFile = (id) => path.join(archivedDir, rolloutName(id));

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.id === undefined) return;
  const { id, method, params } = req;
  log({ method, params });

  if (method === 'initialize') {
    send({ id, result: { userAgent: 'codex-stub/1.0.0' } });
    return;
  }
  if (method === 'thread/start') {
    const threadId = 'thread-' + process.pid + '-' + (nextThread++);
    const ephemeral = Boolean(params && params.ephemeral);
    loaded.set(threadId, { ephemeral });
    if (!ephemeral) {
      fs.writeFileSync(
        activeFile(threadId),
        JSON.stringify({ timestamp: '2026-12-14T10:00:00.000Z', type: 'session_meta', payload: { id: threadId, cwd: params?.cwd || '/work' } }) + '\\n'
      );
    }
    send({ id, result: { thread: { id: threadId, turns: [], ephemeral }, model: 'gpt-5', serviceTier: null } });
    return;
  }
  if (method === 'thread/resume') {
    const threadId = params && params.threadId;
    if (fs.existsSync(archivedFile(threadId)) && !fs.existsSync(activeFile(threadId))) {
      send({ id, error: { code: -32600, message: 'thread ' + threadId + ' is archived' } });
      return;
    }
    if (!fs.existsSync(activeFile(threadId))) {
      send({ id, error: { code: -32600, message: 'no rollout found for thread id ' + threadId } });
      return;
    }
    loaded.set(threadId, { ephemeral: false });
    send({ id, result: { thread: { id: threadId, turns: [] }, model: 'gpt-5', serviceTier: null } });
    return;
  }
  if (method === 'thread/unarchive') {
    const threadId = params && params.threadId;
    if (fs.existsSync(archivedFile(threadId))) {
      fs.renameSync(archivedFile(threadId), activeFile(threadId));
    }
    send({ id, result: {} });
    return;
  }
  if (method === 'thread/archive') {
    const threadId = params && params.threadId;
    if (failArchive) {
      send({ id, error: { code: -32603, message: 'simulated archive failure' } });
      return;
    }
    loaded.delete(threadId);
    if (fs.existsSync(activeFile(threadId))) {
      fs.renameSync(activeFile(threadId), archivedFile(threadId));
    }
    send({ id, result: {} });
    send({ method: 'thread/archived', params: { threadId } });
    return;
  }
  if (method === 'turn/start') {
    const threadId = params && params.threadId;
    if (!loaded.has(threadId)) {
      send({ id, error: { code: -32600, message: 'thread ' + threadId + ' is not loaded' } });
      return;
    }
    const turnId = 'turn-' + process.pid + '-' + (nextTurn++);
    const itemId = 'item-' + turnId;
    send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
    setImmediate(() => {
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } });
      send({ method: 'item/started', params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: 'Done.' } } });
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: 'Done.' } } });
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
    });
    return;
  }
  send({ id, result: {} });
});
`

function makeRecord(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    schemaVersion: 2,
    sessionId: 'sess-1',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:bot-home',
      workspaceKind: 'folder'
    },
    provider: 'codex',
    providerHandleChain: [],
    accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, '/tmp/codex-home'),
    lease: {
      sessionId: 'sess-1',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'k',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

function makeBot(homeSessionId: string): Parameters<typeof botHomes>[0] {
  return { chatSessionId: homeSessionId }
}

function makeAutomation(overrides: Partial<Automation>): Automation {
  return {
    id: 'auto-1',
    name: 'Scheduled check',
    prompt: 'Check status',
    precheck: null,
    agentId: 'codex',
    surface: 'chat',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'wt-1',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 1,
    enabled: true,
    nextRunAt: 2,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeRun(overrides: Partial<AutomationRun>): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Scheduled check',
    scheduledFor: 1,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'wt-1',
    sessionKind: 'chat',
    chatSessionId: 'sess-1',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1,
    dispatchedAt: 1,
    createdAt: 1,
    ...overrides
  }
}

describe('isCodexBackgroundRun single classifier', () => {
  const bot = makeBot('home-owner')
  const lookAround = {
    botOfLook: (id: string) => (id === 'look-1' ? 'bot-1' : null),
    botOfTidyUp: (id: string) => (id === 'tidy-1' ? 'bot-1' : null)
  }

  it('matches Look around, Tidy-up (stored and legacy), bot runsIn=new, and repo reuseSession=false', () => {
    const botAutoNew = makeAutomation({
      id: 'auto-bot-new',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
    })
    const repoAutoNew = makeAutomation({ id: 'auto-repo-new', reuseSession: false })
    const sources: CodexBackgroundRunSources = {
      lookAround,
      bots: () => [bot],
      automations: () => [botAutoNew, repoAutoNew],
      automationRuns: () => [
        makeRun({ id: 'r1', automationId: 'auto-bot-new', chatSessionId: 'bot-auto-new-sess' }),
        makeRun({ id: 'r2', automationId: 'auto-repo-new', chatSessionId: 'repo-auto-new-sess' })
      ]
    }

    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'look-1' }), sources)).toBe(true)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'tidy-1' }), sources)).toBe(true)
    expect(
      isCodexBackgroundRun(
        makeRecord({
          sessionId: 'legacy-look',
          conversationName: 'Look around',
          lastTurn: { at: 1, state: 'settled', prompt: `${LOOK_AROUND_PROMPT_OPENING} check` }
        }),
        sources
      )
    ).toBe(true)
    expect(
      isCodexBackgroundRun(
        makeRecord({
          sessionId: 'legacy-tidy',
          conversationName: 'Tidy-up',
          lastTurn: { at: 1, state: 'settled', prompt: `${TIDY_UP_PROMPT_OPENING} check` }
        }),
        sources
      )
    ).toBe(true)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'bot-auto-new-sess' }), sources)).toBe(true)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'repo-auto-new-sess' }), sources)).toBe(
      true
    )
  })

  it('never matches Home chats, normal chats, workers, in-chat/reused/linked automations, unknown automations, or non-Codex', () => {
    const botAutoChat = makeAutomation({
      id: 'auto-bot-chat',
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
    })
    const botAutoLinked = makeAutomation({
      id: 'auto-bot-linked',
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'thread' }
    })
    const repoAutoReused = makeAutomation({ id: 'auto-repo-reused', reuseSession: true })
    const sources: CodexBackgroundRunSources = {
      lookAround,
      bots: () => [bot],
      automations: () => [botAutoChat, botAutoLinked, repoAutoReused],
      automationRuns: () => [
        makeRun({ id: 'r1', automationId: 'auto-bot-chat', chatSessionId: 'home-owner' }),
        makeRun({ id: 'r2', automationId: 'auto-bot-chat', chatSessionId: 'side-chat-1' }),
        makeRun({ id: 'r3', automationId: 'auto-bot-linked', chatSessionId: 'linked-thread-sess' }),
        makeRun({ id: 'r4', automationId: 'auto-repo-reused', chatSessionId: 'reused-chat-sess' }),
        makeRun({ id: 'r5', automationId: 'deleted-auto', chatSessionId: 'orphan-auto-sess' })
      ],
      isThreadLinked: (id) => id === 'linked-thread-sess',
      isWorker: (record) => record.sessionId === 'worker-1'
    }

    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'home-owner' }), sources)).toBe(false)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'normal-chat' }), sources)).toBe(false)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'worker-1' }), sources)).toBe(false)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'side-chat-1' }), sources)).toBe(false)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'linked-thread-sess' }), sources)).toBe(
      false
    )
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'reused-chat-sess' }), sources)).toBe(false)
    expect(isCodexBackgroundRun(makeRecord({ sessionId: 'orphan-auto-sess' }), sources)).toBe(false)
    expect(
      isCodexBackgroundRun(makeRecord({ sessionId: 'look-1', provider: 'claude' }), sources)
    ).toBe(false)
    expect(
      isCodexBackgroundRun(makeRecord({ sessionId: 'look-1', provider: 'antigravity' }), sources)
    ).toBe(false)
  })
})

async function createStubCodexHarness(options: {
  isBackgroundRun: (record: AgentSessionRecord) => boolean
  ephemeralSessionIds?: ReadonlySet<string>
  failArchive?: boolean
}) {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-bg-archive-'))
  const codexHome = join(root, 'codex-home')
  const workDir = join(root, 'work')
  const stubScript = join(root, 'stub-codex.cjs')
  const logPath = join(root, 'rpc.jsonl')
  mkdirSync(codexHome, { recursive: true })
  mkdirSync(workDir, { recursive: true })
  writeFileSync(stubScript, STUB_CODEX_APP_SERVER_SCRIPT)

  const store = await openTestAgentSessionRecordStore(root)
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

  const adapter = new CodexStructuredSessionAdapter({
    logger,
    sharedServers: () => false,
    readProcessStartTime: async () => 1_700_000_000_000,
    resolveLaunch: async ({ identity }) => {
      const rec = store.getRecord(identity.sessionId)
      const head = rec?.providerHandleChain.at(-1)?.handle
      const resumeThreadId =
        head && typeof head === 'object' && 'nativeId' in head && typeof head.nativeId === 'string'
          ? head.nativeId
          : null
      return {
        command: process.execPath,
        prefixArgs: [],
        args: [stubScript],
        cwd: workDir,
        codexHome,
        resumeThreadId,
        ...(options.ephemeralSessionIds?.has(identity.sessionId)
          ? { ephemeral: true as const }
          : {}),
        env: {
          ...process.env,
          CODEX_HOME: codexHome,
          STUB_CODEX_LOG: logPath,
          ...(options.failArchive ? { STUB_FAIL_ARCHIVE: '1' } : {})
        }
      }
    }
  })

  const agents = new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const host = new StructuredAgentSessionHost({
    agents,
    logger,
    store,
    adapter: router,
    journalDatabase,
    claimKeyId: 'test-key',
    probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
      outcome: 'pid-absent'
    }))
  })
  const stopArchive = attachCodexBackgroundRunArchive(host, options.isBackgroundRun)

  cleanups.push(async () => {
    stopArchive()
    await host.flushAllStreamedEvents().catch(() => {})
    await router.closeAll().catch(() => {})
    await closeTestAgentSessionDatabase(root)
    rmSync(root, { recursive: true, force: true })
  })

  const caller = { callerKey: 'test:1', resolvedBy: 'desktop-renderer' as const }
  const opId = () => createStructuredAgentSessionOperationId(() => randomUUID(), Date.now())

  async function runTurn(sessionId: string, text: string): Promise<string> {
    const existing = store.getRecord(sessionId)
    if (!existing) {
      const params = {
        envelope: {
          sessionId,
          clientOperationId: opId(),
          expectedRuntimeFence: null,
          payloadFingerprint: '0'.repeat(64)
        },
        location: {
          executionHostId: 'local' as const,
          wslDistro: null,
          workspaceId: `folder:${workDir}`,
          workspaceKind: 'folder' as const
        },
        provider: 'codex' as const,
        agent: 'codex' as const,
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, codexHome),
        runtimeKind: 'native' as const
      }
      params.envelope.payloadFingerprint = computeAgentSessionPayloadFingerprint({
        method: 'agentSession.attach',
        sessionId,
        fields: attachFingerprintFields(params)
      })
      const attached = await host.attach(caller, params)
      if (!attached.ok) {
        throw new Error(`attach failed: ${JSON.stringify(attached)}`)
      }
    }
    const completed = new Promise<void>((resolve) => {
      const unsub = host.subscribeTurnCompletions({
        id: `wait-${randomUUID()}`,
        emit: (event) => {
          if (event.type === 'completion' && event.completion.sessionId === sessionId) {
            unsub()
            resolve()
          }
        }
      })
    })
    const current = store.getConversation(sessionId)!
    const sent = await host.send(
      caller,
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: current.currentFence,
        delivery: 'queue-if-active',
        body: structuredAgentSessionSendBody(text, [])
      })
    )
    expect(sent.ok).toBe(true)
    await completed
    const head = store.getRecord(sessionId)?.providerHandleChain.at(-1)?.handle
    return head && 'nativeId' in head ? head.nativeId : ''
  }

  const rpcCalls = (): { method: string; params?: Record<string, unknown> }[] =>
    existsSync(logPath)
      ? readFileSync(logPath, 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []

  const activeRolloutPath = (threadId: string) =>
    join(codexHome, 'sessions', '2026', '12', '14', `rollout-2026-12-14T10-00-00-${threadId}.jsonl`)
  const archivedRolloutPath = (threadId: string) =>
    join(codexHome, 'archived_sessions', `rollout-2026-12-14T10-00-00-${threadId}.jsonl`)

  return { host, logger, runTurn, rpcCalls, activeRolloutPath, archivedRolloutPath }
}

describe('Codex structured wiring background run archive (real stub app-server)', () => {
  it('archives Look around, legacy persisted Tidy-up, bot runsIn=new, and repo reuseSession=false on settle, and moves their rollouts', async () => {
    const bot = makeBot('home-chat')
    const sources: CodexBackgroundRunSources = {
      lookAround: {
        botOfLook: (id) => (id === 'look-run' ? 'bot-1' : null),
        botOfTidyUp: (id) =>
          id === 'legacy-tidy-run' || id === 'ephemeral-tidy-run' ? 'bot-1' : null
      },
      bots: () => [bot],
      automations: () => [
        makeAutomation({
          id: 'auto-bot-new',
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
        }),
        makeAutomation({ id: 'auto-repo-new', reuseSession: false }),
        makeAutomation({
          id: 'auto-bot-chat',
          bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
        })
      ],
      automationRuns: () => [
        makeRun({ id: 'r1', automationId: 'auto-bot-new', chatSessionId: 'bot-auto-run' }),
        makeRun({ id: 'r2', automationId: 'auto-repo-new', chatSessionId: 'repo-auto-run' }),
        makeRun({ id: 'r3', automationId: 'auto-bot-chat', chatSessionId: 'home-chat' })
      ],
      isWorker: (record) => record.sessionId === 'worker-run'
    }

    const harness = await createStubCodexHarness({
      isBackgroundRun: (record) => isCodexBackgroundRun(record, sources),
      ephemeralSessionIds: new Set(['ephemeral-tidy-run'])
    })

    for (const sessionId of ['look-run', 'legacy-tidy-run', 'bot-auto-run', 'repo-auto-run']) {
      const threadId = await harness.runTurn(sessionId, 'Run check')
      await vi.waitFor(() => {
        expect(existsSync(harness.archivedRolloutPath(threadId))).toBe(true)
      })
      expect(existsSync(harness.activeRolloutPath(threadId))).toBe(false)
      expect(harness.rpcCalls()).toContainEqual({
        method: 'thread/archive',
        params: { threadId }
      })
    }

    // Routine ephemeral Tidy-up skips thread/archive cleanly.
    const ephemeralThreadId = await harness.runTurn('ephemeral-tidy-run', 'Tidy up')
    await new Promise((r) => setTimeout(r, 80))
    expect(
      harness
        .rpcCalls()
        .filter((c) => c.method === 'thread/archive' && c.params?.threadId === ephemeralThreadId)
    ).toEqual([])

    // Home chat, normal chat, and worker never archive.
    for (const sessionId of ['home-chat', 'normal-chat', 'worker-run']) {
      const threadId = await harness.runTurn(sessionId, 'Hello')
      await new Promise((r) => setTimeout(r, 80))
      expect(existsSync(harness.activeRolloutPath(threadId))).toBe(true)
      expect(existsSync(harness.archivedRolloutPath(threadId))).toBe(false)
      expect(
        harness
          .rpcCalls()
          .filter((c) => c.method === 'thread/archive' && c.params?.threadId === threadId)
      ).toEqual([])
    }
  }, 20_000)

  it('unarchives and resumes an archived background run cleanly on a follow-up send', async () => {
    const harness = await createStubCodexHarness({
      isBackgroundRun: (record) => record.sessionId === 'look-resume'
    })

    const threadId = await harness.runTurn('look-resume', 'Initial look')
    await vi.waitFor(() => {
      expect(existsSync(harness.archivedRolloutPath(threadId))).toBe(true)
    })
    await vi.waitFor(() => {
      expect(harness.host.agentRunning('look-resume')).toBe(false)
    })

    // Follow-up send triggers thread/unarchive + thread/resume and succeeds.
    const resumedThreadId = await harness.runTurn('look-resume', 'Follow-up question')
    expect(resumedThreadId).toBe(threadId)
    expect(harness.rpcCalls()).toContainEqual({
      method: 'thread/unarchive',
      params: { threadId }
    })
    expect(existsSync(harness.activeRolloutPath(threadId))).toBe(true)
  }, 20_000)

  it('logs a failed thread/archive call without failing or delaying the run result', async () => {
    const harness = await createStubCodexHarness({
      isBackgroundRun: (record) => record.sessionId === 'look-fail-archive',
      failArchive: true
    })

    const threadId = await harness.runTurn('look-fail-archive', 'Run check')
    await vi.waitFor(() => {
      expect(harness.logger.warn).toHaveBeenCalledWith(
        'archiving a Codex background run failed',
        expect.objectContaining({ sessionId: 'look-fail-archive' })
      )
    })
    expect(existsSync(harness.activeRolloutPath(threadId))).toBe(true)
  }, 20_000)
})
