import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  CODEX_STRUCTURED_HANDLE_NAMESPACE,
  isAgentSessionProviderHandleInNamespace
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { PROVIDER_EXIT_ROW_PREFIX } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { CodexStructuredSessionAdapter } from '../../../../codex/structured/session-lifecycle/codex-structured-session-adapter'
import { spawnCodexAppServerConnection } from '../../../../codex/app-server/codex-app-server-connection'
import {
  setCodexSharedServerProblemTelemetry,
  type CodexSharedServerProblemFacts
} from '../../../../codex/app-server/codex-server-launch-telemetry'
import { CODEX_SHARED_SERVER_HUNG_MS } from '../../../../codex/app-server/shared-servers/codex-shared-server-hang-watch'
import { CodexSharedServerPool } from '../../../../codex/app-server/shared-servers/codex-shared-server-pool'
import {
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { closeTestJournalHostDatabase } from '../../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { StructuredAgentSessionHost } from '../structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../structured-agent-session-logger'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  hostTestAttachParams,
  hostTestOperationId,
  resetHostTestOperationIds
} from './structured-agent-session-host-test-data.test-fixture'
import {
  eventually,
  rigMessage
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../../../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from '../../../../runtime/orchestration/workers/turn-stops/chat-worker-error-escalation'
import { reportChatWorkerProviderDeath } from '../../../../runtime/orchestration/workers/turn-stops/chat-worker-provider-death'
import { observeChatWorkerWorking } from '../../../../runtime/orchestration/workers/turn-stops/chat-worker-turn-stops'
import { startCodexTurn } from '../../../../codex/structured/turns/codex-structured-turn-start'
import { createCodexDispatchEchoes } from '../../../../codex/structured/turns/codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from '../../../../codex/structured/turns/codex-structured-turn-open-wait'

const CALLER = { callerKey: 'client-1' }

// Stand-in stdio Codex app-server driven by env vars (no network or real accounts).
const STANDIN_CODEX_SCRIPT = `
const fs = require('node:fs');
const readline = require('node:readline');
const logFile = process.env.STANDIN_LOG;
const mode = process.env.STANDIN_MODE || 'normal';
const delayMs = Number(process.env.STANDIN_DELAY_MS || '0');
const strayFrame = process.env.STANDIN_STRAY_FRAME === '1';
const account = process.env.CODEX_HOME || 'none';
const record = (entry) => fs.appendFileSync(logFile, JSON.stringify({ ...entry, account, pid: process.pid }) + '\\n');
let turnSeq = 0;
let threadSeq = 0;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { userAgent: 'codex-standin/0.200.0', serverInfo: { version: '0.200.0' } } });
    return;
  }
  if (msg.method === 'thread/start') {
    const id = '019fd532-7c11-7a90-b6de-4e1a2c3d5f' + String(++threadSeq).padStart(2, '0');
    record({ event: 'thread/start', threadId: id });
    send({ id: msg.id, result: { thread: { id, turns: [] }, model: 'gpt-5', modelProvider: 'openai' } });
    return;
  }
  if (msg.method === 'thread/resume') {
    const id = msg.params.threadId;
    record({ event: 'thread/resume', threadId: id });
    send({ id: msg.id, result: { thread: { id, turns: [] }, model: 'gpt-5', modelProvider: 'openai' } });
    return;
  }
  if (msg.method === 'thread/turns/list') {
    send({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === 'thread/loaded/list') {
    send({ id: msg.id, result: { data: [] } });
    return;
  }
  if (msg.method === 'thread/unsubscribe') {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'skills/list' || msg.method === 'config/read' || msg.method === 'model/list') {
    send({ id: msg.id, result: { data: [], skills: [] } });
    return;
  }
  if (msg.method === 'turn/start') {
    const clientId = msg.params.clientUserMessageId;
    const text = (msg.params.input || []).map((b) => b.text || '').join('');
    const threadId = msg.params.threadId;
    record({ event: 'turn/start', clientId, text, threadId });
    const respond = () => {
      const turnId = 'turn-' + (++turnSeq);
      send({ id: msg.id, result: { turn: { id: turnId } } });
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { id: 'user-' + turnId, type: 'userMessage', clientId, content: [{ type: 'text', text }] }
        }
      });
      send({
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { id: 'asst-' + turnId, type: 'agentMessage', text: 'reply:' + text + '@' + account }
        }
      });
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    };
    const isTarget = text.includes('SLOW') || text.includes('HANG');
    if (mode === 'hang' && isTarget) {
      if (strayFrame) {
        setTimeout(() => {
          send({ method: 'thread/tokenUsage/updated', params: { threadId, tokenUsage: {} } });
        }, 20);
      }
      return;
    }
    if (mode === 'delay' && isTarget) {
      setTimeout(respond, delayMs);
      return;
    }
    respond();
    return;
  }
  if (msg.id !== undefined) {
    send({ id: msg.id, result: {} });
  }
});
`

const disposals: (() => Promise<void> | void)[] = []

afterEach(async () => {
  setCodexSharedServerProblemTelemetry(undefined)
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

type StandinHarness = Awaited<ReturnType<typeof createStandinHarness>>

async function createStandinHarness(options: {
  sessionId?: string
  requestTimeoutMs?: number
  modeA: 'normal' | 'delay' | 'hang'
  delayMsA?: number
  strayFrameA?: boolean
  sharedPool?: CodexSharedServerPool
  hostDeps?: Partial<ConstructorParameters<typeof StructuredAgentSessionHost>[0]>
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-timeout-'))
  const scriptPath = join(root, 'standin-codex.cjs')
  const logPath = join(root, 'standin.jsonl')
  const homeA = join(root, 'home-a')
  const homeB = join(root, 'home-b')
  await Promise.all([
    writeFile(scriptPath, STANDIN_CODEX_SCRIPT),
    writeFile(logPath, ''),
    mkdir(homeA),
    mkdir(homeB)
  ])

  let currentHome = homeA
  const sessionId = options.sessionId ?? testOrcaSessionId('9a1c5b2e-7d4f-4a11-8e92-3c6f1d8b4e20')
  resetHostTestOperationIds()
  const store = await openTestAgentSessionRecordStore(root, {})
  const journalDatabase = await openTestAgentSessionDatabase(root)

  let host!: StructuredAgentSessionHost
  const adapter = new CodexStructuredSessionAdapter({
    requestTimeoutMs: options.requestTimeoutMs,
    sharedServers: () => options.sharedPool !== undefined,
    openConnection: options.sharedPool
      ? (launch, handlers) =>
          options.sharedPool!.open(launch, handlers ?? {}, { sessionId, skillRoots: [] })
      : spawnCodexAppServerConnection,
    onEvent: (event) => {
      if ((event.type === 'ended' && 'fence' in event) || event.type === 'options-reported') {
        void host.handleAdapterEvent(event)
      }
    },
    onHeldSendsChanged: ({ sessionId: id }) => host.publishWorkChanged(id),
    onDispatchSettledLate: (settled) => host.mutations.settleLateDispatch(settled),
    resolveLaunch: async (req) => {
      const home = currentHome
      const isA = home === homeA
      return {
        command: process.execPath,
        args: [scriptPath],
        cwd: root,
        codexHome: home,
        resumeThreadId:
          req.identity.providerHandle &&
          isAgentSessionProviderHandleInNamespace(
            req.identity.providerHandle,
            CODEX_STRUCTURED_HANDLE_NAMESPACE
          )
            ? req.identity.providerHandle.nativeId
            : null,
        codexVersion: '0.200.0',
        env: {
          CODEX_HOME: home,
          STANDIN_LOG: logPath,
          STANDIN_MODE: isA ? options.modeA : 'normal',
          STANDIN_DELAY_MS: String(isA ? (options.delayMsA ?? 0) : 0),
          STANDIN_STRAY_FRAME: isA && options.strayFrameA ? '1' : '0'
        }
      }
    }
  })

  host = new StructuredAgentSessionHost({
    agents: claudeAndCodexDeclared(),
    checkpointFolder: (_location, folder) => folder,
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter,
    journalDatabase,
    claimKeyId: 'key-1',
    mintSpawnToken: () => 'spawn-1',
    now: () => NOW,
    launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: currentHome }),
    ...options.hostDeps
  })

  disposals.push(async () => {
    await host.flushAllStreamedEvents()
    options.sharedPool?.retireAuthForHome(homeA)
    options.sharedPool?.retireAuthForHome(homeB)
    await closeTestJournalHostDatabase(root)
    await rm(root, { recursive: true, force: true })
  })

  const attach = async (id = sessionId) => {
    const res = await host.attach(
      CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: id,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: undefined,
        accountHome: { variable: 'CODEX_HOME', path: currentHome }
      })
    )
    expect(res).toMatchObject({ ok: true })
  }
  await attach(sessionId)

  const send = (text: string, id = sessionId) => {
    const body = rigMessage(text)
    const clientOperationId = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body) }
    const fence = store.getRecord(id)?.lease.runtimeFence ?? 1
    return {
      id: clientOperationId,
      result: host.send(CALLER, {
        envelope: {
          sessionId: id,
          clientOperationId,
          expectedRuntimeFence: fence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.send',
            sessionId: id,
            fields
          })
        },
        ...fields,
        body,
        userSend: true as const
      })
    }
  }

  const readHistory = async (id = sessionId) => {
    const page = await host.history({ sessionId: id, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    return page.page.items
  }

  const exitRows = async (id = sessionId) =>
    (await readHistory(id)).filter((item) => {
      const key = parseAgentJournalItemKey(item.itemId)
      return (
        item.body.kind === 'status' &&
        item.body.tone === 'error' &&
        key?.provider === 'orca' &&
        key.clientMessageId.startsWith(PROVIDER_EXIT_ROW_PREFIX)
      )
    })

  const readLog = async () => {
    const raw = await import('node:fs/promises').then((fs) => fs.readFile(logPath, 'utf8'))
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  }

  return {
    root,
    sessionId,
    homeA,
    homeB,
    host,
    store,
    adapter,
    attach,
    send,
    readHistory,
    exitRows,
    readLog,
    switchToB: () => {
      currentHome = homeB
    }
  }
}

async function waitForAssistantReply(harness: StandinHarness, substring: string) {
  await eventually(async () => {
    const items = await harness.readHistory()
    expect(
      items.some(
        (item) =>
          item.body.kind === 'message' &&
          item.body.role === 'assistant' &&
          item.body.blocks.some((b) => b.type === 'text' && b.text.includes(substring))
      )
    ).toBe(true)
  })
}

describe('Codex unanswered turn/start handling (#101632)', () => {
  it('defaults only turn/start to the 120s bound while leaving turn/steer at its existing default', async () => {
    const calls: { method: string; timeoutMs: number | null | undefined }[] = []
    const host = {
      threadId: 'thread-1',
      options: new Map<string, string>(),
      dispatchEchoes: createCodexDispatchEchoes(),
      activeTurnIds: new Set<string>(),
      turnOpenWaits: createCodexTurnOpenWaits(),
      connection: {
        request: vi.fn(
          async (
            method: string,
            _params?: Record<string, unknown>,
            opts?: { timeoutMs?: number | null }
          ) => {
            calls.push({ method, timeoutMs: opts?.timeoutMs })
            return { turn: { id: 'turn-1' } }
          }
        )
      }
    }
    await startCodexTurn(host, {
      clientMessageId: 'm-start',
      body: rigMessage('hello')
    })
    host.activeTurnIds.add('turn-1')
    await startCodexTurn(host, {
      clientMessageId: 'm-steer',
      liveTurnId: 'turn-1',
      body: rigMessage('steer')
    })
    expect(calls).toEqual([
      { method: 'turn/start', timeoutMs: CODEX_SHARED_SERVER_HUNG_MS },
      { method: 'turn/steer', timeoutMs: undefined }
    ])
  })

  it('keeps a slow turn/start held across an account switch until a late reply arrives, then runs the next message on the new account', async () => {
    const harness = await createStandinHarness({
      requestTimeoutMs: 2_000,
      modeA: 'delay',
      delayMsA: 350
    })

    // Warm up on account A so the conversation has thread-1.
    const warmup = harness.send('warmup')
    expect(await warmup.result).toMatchObject({ ok: true })
    await waitForAssistantReply(harness, `reply:warmup@${harness.homeA}`)

    // Send a slow turn/start, switch account A -> B, and trigger releaseOffAccount mid-wait.
    const m1 = harness.send('SLOW first')
    expect(await m1.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const log = await harness.readLog()
      expect(log.some((e) => e.event === 'turn/start' && e.text === 'SLOW first')).toBe(true)
    })
    const childBefore = harness.host.collaboratorsForTests().sessions.get(harness.sessionId)?.child
    harness.switchToB()
    await harness.host.releaseOffAccount(harness.sessionId, () => true)
    expect(harness.host.collaboratorsForTests().sessions.get(harness.sessionId)?.child).toBe(
      childBefore
    )

    // Late reply arrives before the bound: runs once, no exit row.
    await waitForAssistantReply(harness, `reply:SLOW first@${harness.homeA}`)
    expect(await harness.exitRows()).toEqual([])

    // Next message moves to account B on the same thread-1.
    const m2 = harness.send('second on B')
    expect(await m2.result).toMatchObject({ ok: true })
    await waitForAssistantReply(harness, `reply:second on B@${harness.homeB}`)

    const log = await harness.readLog()
    const slowWrites = log.filter((e) => e.event === 'turn/start' && e.text === 'SLOW first')
    expect(slowWrites).toHaveLength(1)
    expect(log).toContainEqual(
      expect.objectContaining({
        event: 'thread/resume',
        threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f01',
        account: harness.homeB
      })
    )
    expect(await harness.exitRows()).toEqual([])
  })

  it('retires an unanswered own-server Codex at the deadline with one providerExited row, telemetry, no resend, and runs waiting input on the new account', async () => {
    const telemetry: { reason: string; props: CodexSharedServerProblemFacts['props'] }[] = []
    setCodexSharedServerProblemTelemetry((reason, facts) => {
      telemetry.push({ reason, props: facts.props })
    })

    const harness = await createStandinHarness({
      requestTimeoutMs: 250,
      modeA: 'hang'
    })

    const warmup = harness.send('warmup')
    expect(await warmup.result).toMatchObject({ ok: true })
    await waitForAssistantReply(harness, `reply:warmup@${harness.homeA}`)

    const m1 = harness.send('HANG secret prompt text')
    expect(await m1.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const log = await harness.readLog()
      expect(
        log.some((e) => e.event === 'turn/start' && e.text === 'HANG secret prompt text')
      ).toBe(true)
    })

    // Switch account and queue a second message while m1 is still hanging.
    harness.switchToB()
    const m2 = harness.send('after hang on B')
    expect(await m2.result).toMatchObject({ ok: true })

    // Deadline expires: m2 runs on fresh Codex B in the same conversation, m1 never resent.
    await waitForAssistantReply(harness, `reply:after hang on B@${harness.homeB}`)

    const rows = await harness.exitRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.body).toMatchObject({
      kind: 'status',
      tone: 'error',
      text: 'Codex stopped while this response was in progress. You can continue in this conversation.',
      failure: expect.objectContaining({ kind: 'providerExited' })
    })

    // m1 is settled unknown + recovered (not blocking the chat or future account moves) and written once.
    const journal = harness.host.collaboratorsForTests().sessions.get(harness.sessionId)!.journal
    await eventually(async () => {
      const sub = await journal.reads.submission(m1.id)
      expect(sub?.dispatchState).toBe('unknown')
      expect(sub?.recovered).toBe(true)
    })
    const log = await harness.readLog()
    expect(
      log.filter((e) => e.event === 'turn/start' && e.text === 'HANG secret prompt text')
    ).toHaveLength(1)
    expect(log).toContainEqual(
      expect.objectContaining({
        event: 'thread/resume',
        threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f01',
        account: harness.homeB
      })
    )

    // Telemetry: extended codex_shared_server_problem on dedicated server, no ids or content.
    expect(telemetry).toContainEqual({
      reason: 'hang_retired',
      props: expect.objectContaining({
        stage: 'turn_start_unanswered',
        mode: 'dedicated',
        error_class: 'timeout'
      })
    })
    const serialized = JSON.stringify(telemetry)
    expect(serialized).not.toContain(harness.sessionId)
    expect(serialized).not.toContain('019fd532-7c11-7a90-b6de-4e1a2c3d5f01')
    expect(serialized).not.toContain('secret prompt')
  })

  it('sends a worker coordinator exactly one report when a Codex chat worker turn/start times out', async () => {
    const sessionId = testOrcaSessionId('3d8f1a20-4c9b-4e52-91ab-7e2c4f8a1b30')
    const handle = mintStructuredWorkerHandle()
    const db = new OrchestrationDb(':memory:')
    disposals.push(() => {
      structuredWorkerIdentities.forget(handle)
      db.close()
    })
    const run = db.runs.createRun({
      objective: 'test unanswered codex start',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const task = db.tasks.createTask({ spec: 'do work', runId: run.id })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: mintStructuredWorkerPaneKey(sessionId),
      processIncarnation: structuredWorkerProcessIncarnation(sessionId),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: HOST_TEST_LOCATION.workspaceId,
      terminalOwnership: 'created',
      effects: [],
      setupState: 'not_applicable'
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)

    const reportDeps = { getDb: () => db, notify: vi.fn(), isWaitingForMail: () => false }
    const pendingReports: Promise<void>[] = []
    let lastStatus: string | null = null

    const harness = await createStandinHarness({
      sessionId,
      requestTimeoutMs: 250,
      modeA: 'hang',
      hostDeps: {
        onSessionStatusChanged: (summary) => {
          if (summary.status !== lastStatus) {
            lastStatus = summary.status
            if (summary.status === 'working') {
              observeChatWorkerWorking(sessionId, reportDeps)
            }
          }
        },
        onRequestFailure: (failure) => {
          pendingReports.push(escalateChatWorkerError(failure, reportDeps))
        },
        onIdleProviderDeath: (death) => reportChatWorkerProviderDeath(death, reportDeps)
      }
    })

    const warmup = harness.send('warmup')
    expect(await warmup.result).toMatchObject({ ok: true })
    await waitForAssistantReply(harness, `reply:warmup@${harness.homeA}`)

    const m1 = harness.send('HANG worker task')
    expect(await m1.result).toMatchObject({ ok: true })

    await eventually(async () => {
      expect(await harness.exitRows()).toHaveLength(1)
    })
    await Promise.all(pendingReports)

    await eventually(() => {
      const mail = db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
      expect(mail).toHaveLength(1)
    })
    // Wait briefly to confirm no duplicate report arrives after handover settles.
    await new Promise((r) => setTimeout(r, 100))
    const mail = db.runDeliveries.getUnreadRunMailbox(run.id, 20, ['escalation'])
    expect(mail).toHaveLength(1)
  })

  it('closes only the hung chat on a shared server when a stray frame cancels the unanswered watch, leaving sibling chats alive', async () => {
    const pool = new CodexSharedServerPool(spawnCodexAppServerConnection)
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-shared-stray-'))
    const scriptPath = join(root, 'standin-codex.cjs')
    const logPath = join(root, 'standin.jsonl')
    const homeA = join(root, 'home-a')
    const homeB = join(root, 'home-b')
    await Promise.all([
      writeFile(scriptPath, STANDIN_CODEX_SCRIPT),
      writeFile(logPath, ''),
      mkdir(homeA),
      mkdir(homeB)
    ])

    let currentHome = homeA
    const sessionA = testOrcaSessionId('5b1c5b2e-7d4f-4a11-8e92-3c6f1d8b4e21')
    const sessionB = testOrcaSessionId('6b1c5b2e-7d4f-4a11-8e92-3c6f1d8b4e22')
    resetHostTestOperationIds()
    const store = await openTestAgentSessionRecordStore(root, {})
    const journalDatabase = await openTestAgentSessionDatabase(root)
    let host!: StructuredAgentSessionHost
    const adapter = new CodexStructuredSessionAdapter({
      requestTimeoutMs: 250,
      sharedServers: () => true,
      openConnection: (launch, handlers) => {
        const sid = launch.env?.ORCA_TEST_SID ?? sessionA
        const { ORCA_TEST_SID: _omit, ...sharedEnv } = launch.env ?? {}
        return pool.open({ ...launch, env: sharedEnv }, handlers ?? {}, {
          sessionId: sid,
          skillRoots: [],
          codexVersion: '0.200.0'
        })
      },
      onEvent: (event) => {
        if ((event.type === 'ended' && 'fence' in event) || event.type === 'options-reported') {
          void host.handleAdapterEvent(event)
        }
      },
      onHeldSendsChanged: ({ sessionId: id }) => host.publishWorkChanged(id),
      onDispatchSettledLate: (settled) => host.mutations.settleLateDispatch(settled),
      resolveLaunch: async (req) => {
        const home = currentHome
        return {
          command: process.execPath,
          args: [scriptPath],
          cwd: root,
          codexHome: home,
          resumeThreadId:
            req.identity.providerHandle &&
            isAgentSessionProviderHandleInNamespace(
              req.identity.providerHandle,
              CODEX_STRUCTURED_HANDLE_NAMESPACE
            )
              ? req.identity.providerHandle.nativeId
              : null,
          codexVersion: '0.200.0',
          env: {
            CODEX_HOME: home,
            STANDIN_LOG: logPath,
            STANDIN_MODE: home === homeA ? 'hang' : 'normal',
            STANDIN_STRAY_FRAME: home === homeA ? '1' : '0',
            ORCA_TEST_SID: req.identity.sessionId
          }
        }
      }
    })
    host = new StructuredAgentSessionHost({
      agents: claudeAndCodexDeclared(),
      checkpointFolder: (_location, folder) => folder,
      logger: createStructuredAgentSessionLogger(),
      store,
      adapter,
      journalDatabase,
      claimKeyId: 'key-1',
      mintSpawnToken: () => 'spawn-1',
      now: () => NOW,
      launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: currentHome })
    })
    disposals.push(async () => {
      await host.flushAllStreamedEvents()
      pool.retireAuthForHome(homeA)
      pool.retireAuthForHome(homeB)
      await closeTestJournalHostDatabase(root)
      await rm(root, { recursive: true, force: true })
    })

    for (const id of [sessionA, sessionB]) {
      expect(
        await host.attach(
          CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId: id,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            providerHandle: undefined,
            accountHome: { variable: 'CODEX_HOME', path: homeA }
          })
        )
      ).toMatchObject({ ok: true })
    }

    const sendTo = (id: string, text: string) => {
      const body = rigMessage(text)
      const clientOperationId = hostTestOperationId()
      const fields = { body: agentSessionMessagePayload(body) }
      const fence = store.getRecord(id)?.lease.runtimeFence ?? 1
      return {
        id: clientOperationId,
        result: host.send(CALLER, {
          envelope: {
            sessionId: id,
            clientOperationId,
            expectedRuntimeFence: fence,
            payloadFingerprint: computeAgentSessionPayloadFingerprint({
              method: 'agentSession.send',
              sessionId: id,
              fields
            })
          },
          ...fields,
          body,
          userSend: true as const
        })
      }
    }

    const waitReply = async (id: string, sub: string) =>
      eventually(async () => {
        const page = await host.history({ sessionId: id, direction: 'tail' })
        expect(page.ok).toBe(true)
        if (!page.ok) {
          return
        }
        expect(
          page.page.items.some(
            (i) =>
              i.body.kind === 'message' &&
              i.body.role === 'assistant' &&
              i.body.blocks.some((b) => b.type === 'text' && b.text.includes(sub))
          )
        ).toBe(true)
      })

    const readSharedLog = async () => {
      const raw = await import('node:fs/promises').then((fs) => fs.readFile(logPath, 'utf8'))
      return raw
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    }

    // Start both chats on the SAME shared server.
    await sendTo(sessionA, 'warm A').result
    await waitReply(sessionA, 'reply:warm A')
    await sendTo(sessionB, 'warm B').result
    await waitReply(sessionB, 'reply:warm B')
    const warmLog = await readSharedLog()
    const pidWarmA = warmLog.find((e) => e.event === 'turn/start' && e.text === 'warm A')?.pid
    const pidWarmB = warmLog.find((e) => e.event === 'turn/start' && e.text === 'warm B')?.pid
    expect(pidWarmA).toBeDefined()
    expect(pidWarmB).toBe(pidWarmA)

    // Chat A hangs with a stray frame cancelling the shared unanswered watch.
    const mA = sendTo(sessionA, 'HANG stray')
    expect(await mA.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const log = await readSharedLog()
      expect(log.some((e) => e.event === 'turn/start' && e.text === 'HANG stray')).toBe(true)
    })
    currentHome = homeB
    const mA2 = sendTo(sessionA, 'recover on B')
    expect(await mA2.result).toMatchObject({ ok: true })

    // Chat A recovers on account B with one exit row and no resend; sibling B stays on the same shared server.
    await waitReply(sessionA, `reply:recover on B@${homeB}`)
    const rowsA = await host.history({ sessionId: sessionA, direction: 'tail' })
    expect(rowsA.ok).toBe(true)
    if (rowsA.ok) {
      const exits = rowsA.page.items.filter((item) => {
        const key = parseAgentJournalItemKey(item.itemId)
        return (
          item.body.kind === 'status' &&
          item.body.tone === 'error' &&
          key?.provider === 'orca' &&
          key.clientMessageId.startsWith(PROVIDER_EXIT_ROW_PREFIX)
        )
      })
      expect(exits).toHaveLength(1)
    }
    // Switch back to homeA before messaging sibling B so B is not replaced for account change.
    currentHome = homeA
    await sendTo(sessionB, 'still alive B').result
    await waitReply(sessionB, `reply:still alive B@${homeA}`)
    const afterLog = await readSharedLog()
    const pidAfterB = afterLog.find(
      (e) => e.event === 'turn/start' && e.text === 'still alive B'
    )?.pid
    expect(pidAfterB).toBe(pidWarmA)
    expect(
      afterLog.filter((e) => e.event === 'turn/start' && e.text === 'HANG stray')
    ).toHaveLength(1)
  })
})
