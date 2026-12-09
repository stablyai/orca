import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { watchBotTurnEnds } from '../bots/bot-run-turn-watch'
import { ClaudeTaskInvocations } from '../claude/background-tasks/claude-task-invocations'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { restateKeptClaudeBackgroundTasks } from '../claude/relay/claude-kept-background-tasks'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { runJournalSqlCommand } from '../native-chat/agent-session-journal/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalItemAppendOptions } from '../native-chat/agent-session-journal/journal-store-contracts'
import { createStructuredAgentSessionHostStatusFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import { chatPaneKey, watchChatNews, type ConversationChat } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import type { ConversationEvent } from './external-conversation-events'
import type { LinkedConversation } from './external-conversation-links'
import { conversationWorkerActivities } from './external-conversation-workers'

const START = 1_800_000_000_000
const CLAUDE_SESSION = 'claude-shared-fixture-1'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

/** Wires real ClaudeChildWorkDecoder + real AgentHookServer + real StatusFeed signal + real SQLite journal + real watchChatNews/ChatTurns. */
function createSharedHarness(provider: 'claude' | 'codex' | 'acp' = 'claude') {
  const dir = mkdtempSync(join(tmpdir(), 'orca-shared-bg-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const sessionId = `sess-shared-${provider}`
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const location = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceId: 'wt-shared-1',
    workspaceKind: 'git-worktree'
  } as const
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: `T9ACME:C9PAY:1800000000.000100:U9AGENT:${provider}`,
    sessionId,
    agent: provider === 'claude' ? 'claude' : 'codex',
    paneKey: chatPaneKey(sessionId),
    bot: { kind: 'bot', botId: 'agent-patch' },
    createdAt: START
  }
  const linked: LinkedConversation = {
    workspace: { worktreeId: 'wt-shared-1', sshHostId: null },
    link
  }
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run('wt-shared-1', sessionId, epoch)

  const reads = journalSqlReads({ point: async (req) => readJournalSqlPoint(db, req) }, sessionId)
  const runTx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }

  let clock = START
  const server = new AgentHookServer()
  const monitorIds = new Set<string>(['toolu_monitor'])
  const invocations = new ClaudeTaskInvocations(undefined, (id) => monitorIds.has(id))
  const decoder = new ClaudeChildWorkDecoder(invocations)
  const sessions = new Map([
    [
      sessionId,
      {
        params: { provider, location },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness journal stub satisfies status-feed publish
        journal: { reads } as never
      }
    ]
  ])
  const statusFeed = createStructuredAgentSessionHostStatusFeed({
    sessions,
    now: () => clock,
    currentWork: async () => null,
    deps: () => ({
      store: {
        getConversation: () => null,
        replacedRuntime: () => undefined,
        listConversations: () => [],
        isSessionTabRetired: () => false
      },
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      statusSink: {
        publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, evidence, p, authority) =>
          server.ingestStructuredChildWork(subject, evidence, p, authority),
        readChildWork: (subject) => server.getStructuredChildWorkViews(subject),
        readChildWorkRecords: (subject) => server.getStructuredChildWork(subject),
        readChildWorkHandles: (subject) => server.getStructuredChildWorkHandles(subject),
        readCommandDetail: (subject, childWorkId) =>
          server.getStructuredCommandDetail(subject, childWorkId)
      }
    })
  })

  const writtenItems: { id: AgentJournalItemIdentity; body: AgentJournalItemBody }[] = []
  const writeItem = (
    itemIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    opts?: Partial<JournalItemAppendOptions>
  ) => {
    writtenItems.push({ id: itemIdentity, body })
    const at = typeof opts?.observedAt === 'number' ? opts.observedAt : clock++
    runTx(() =>
      runJournalSqlCommand(
        db,
        dir,
        {
          target,
          savedAt: at,
          operation: {
            kind: 'item',
            identity: itemIdentity,
            body,
            options: { turnScope: AGENT_JOURNAL_THREAD_SCOPE, ...opts, fence: 1, observedAt: at }
          }
        },
        at
      )
    )
  }

  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (id, body, opts) => writeItem(id, body, opts),
      appendTombstone: () => {},
      publish: () => {}
    }
  })

  const workersRead = vi.fn(async () => new Map([[sessionId, []]]))
  const emitted: ConversationEvent[] = []
  const timers: { delayMs: number; cancelled: boolean }[] = []
  const chats = new ChatTurns({
    setTimer: (_run, delayMs) => {
      const entry = { delayMs, cancelled: false }
      timers.push(entry)
      return {
        cancel: () => {
          entry.cancelled = true
        }
      }
    },
    now: () => clock,
    workerActivities: (links) =>
      conversationWorkerActivities(
        {
          workers: {
            read: workersRead,
            readTasks: (ids) =>
              new Map(ids.map((id) => [id, statusFeed.backgroundWork.read(id).count]))
          }
        },
        links
      ),
    linkedFor: (paneKey) => (paneKey === link.paneKey ? linked : null),
    emit: (event) => emitted.push(event),
    readHookRow: () => null,
    pendingPrompt: () => null,
    chatTurnOrigin: () => 'delivery',
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => false,
    turnOpener: () => null,
    keepAdoptedTurn: () => {}
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat stub supplies the real signal subscription wired by watchChatNews
  const chat = {
    subscribeTurnCompletions: () => () => {},
    reads: {
      subscribeBackgroundWork: statusFeed.backgroundWork.subscribe
    }
  } as unknown as ConversationChat
  const releaseNews = watchChatNews(
    { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    (news) => chats.news(news)
  )

  let operationReads = 0
  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  const botHost = {
    subscribeTurnCompletions: (listener: { emit: typeof emitCompletion }) => {
      emitCompletion = listener.emit
      return () => {}
    },
    subscribe: async () => () => {},
    currentWork: async () => null,
    reads: {
      readBackgroundWork: statusFeed.backgroundWork.read,
      subscribeBackgroundWork: statusFeed.backgroundWork.subscribe
    },
    journalReads: async () => ({
      ...reads,
      operationWindow: async (anchors: Parameters<typeof reads.operationWindow>[0]) => {
        operationReads += 1
        return reads.operationWindow(anchors)
      }
    })
  }

  cleanups.push(() => {
    releaseNews()
    translator.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const frame = (
    message: Record<string, unknown>,
    opts?: { startsTurn?: boolean; clientMessageId?: string }
  ) => {
    const at = clock++
    const withSession = { session_id: CLAUDE_SESSION, ...message }
    decoder.observe(withSession, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message: withSession,
      observedAt: at,
      ...(opts?.startsTurn ? { startsTurn: true } : {}),
      ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {})
    })
    const edges = decoder.drain(at)
    if (edges.length > 0) {
      statusFeed.publishChildWork(sessionId, edges)
    }
  }

  const openPrompt = (clientMessageId: string, text: string, uuid: string) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
    const fingerprint = agentSessionSendBodyFingerprint(sessionId, body)
    const identity = {
      sessionId,
      workspaceId: 'wt-shared-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      agent: provider,
      providerHandle: null
    }
    runTx(() =>
      applyJournalDomainSubmission(
        db,
        dir,
        target,
        {
          kind: 'submission',
          input: {
            clientMessageId,
            body,
            payloadFingerprint: fingerprint,
            fence: 1,
            origin: 'client',
            source: { kind: 'user' },
            handoverRecorded: true
          }
        },
        { identity },
        clock++
      )
    )
    runTx(() =>
      applyJournalDomainDispatch(
        db,
        target,
        {
          kind: 'dispatch',
          input: {
            clientMessageId,
            state: 'accepted',
            providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid },
            fence: 1
          }
        },
        clock++
      )
    )
    frame(
      {
        type: 'user',
        uuid,
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text }] }
      },
      { startsTurn: true, clientMessageId }
    )
    return { sessionId, clientMessageId, fingerprint }
  }

  return {
    sessionId,
    link,
    decoder,
    statusFeed,
    chats,
    botHost,
    emitted,
    timers,
    workersRead,
    writtenItems,
    frame,
    openPrompt,
    notifyTurnEnd: () => emitCompletion({ type: 'completion', completion: { sessionId } }),
    operationReads: () => operationReads
  }
}

describe('shared live background-work signal across Slack task counts, automation hold, and follow-ups', () => {
  it('drops Slack count 2 -> 1 -> 0 instantly with zero timers and zero wakes or DB reads on progress ticks', async () => {
    const h = createSharedHarness('claude')
    const signalWakes: { count: number; blocking: boolean }[] = []
    h.statusFeed.backgroundWork.subscribe((_, summary) => signalWakes.push(summary), h.sessionId)

    h.frame({
      type: 'assistant',
      uuid: 'a-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_a1',
            name: 'Agent',
            input: { prompt: 'sub1', run_in_background: true }
          },
          {
            type: 'tool_use',
            id: 'toolu_a2',
            name: 'Agent',
            input: { prompt: 'sub2', run_in_background: true }
          }
        ]
      }
    })
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent_1',
      tool_use_id: 'toolu_a1',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Subagent 1',
      uuid: 'ts-1'
    })
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent_2',
      tool_use_id: 'toolu_a2',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Subagent 2',
      uuid: 'ts-2'
    })
    await h.chats.workers.check(h.link.paneKey, 'turn-ended')
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers).toEqual([])
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 2 })

    const wakesBeforeTicks = signalWakes.length
    const emittedBeforeTicks = h.emitted.length
    for (let i = 1; i <= 30; i += 1) {
      h.frame({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'agent_1',
        tool_use_id: 'toolu_a1',
        last_tool_name: 'Read',
        usage: { total_tokens: i * 500, tool_uses: i, duration_ms: i * 100 },
        uuid: `tp-${i}`
      })
    }
    expect(signalWakes).toHaveLength(wakesBeforeTicks)
    expect(h.emitted).toHaveLength(emittedBeforeTicks)
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers).toEqual([])

    // One subagent finishes -> Slack count drops 2 -> 1 synchronously with 0 timers and 0 DB reads.
    h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_1',
      tool_use_id: 'toolu_a1',
      status: 'completed',
      summary: 'Subagent 1 done',
      uuid: 'tn-1'
    })
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 1 })
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers).toEqual([])

    // Second subagent finishes -> Slack count drops 1 -> 0 synchronously.
    h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_2',
      tool_use_id: 'toolu_a2',
      status: 'completed',
      summary: 'Subagent 2 done',
      uuid: 'tn-2'
    })
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 0 })
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers).toEqual([])
  })

  it('keeps counting and holding a kept-restart background Bash command (kind unknown) and never holds non-Claude agents', async () => {
    const h = createSharedHarness('claude')
    const send = h.openPrompt('msg-kept', 'Continue build', 'u-kept-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.botHost as never, { waitForBackgroundWork: true })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    h.frame({
      type: 'assistant',
      uuid: 'a-kept-0',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_kept_slack',
            name: 'Bash',
            input: { command: 'pnpm build', run_in_background: true }
          }
        ]
      }
    })
    restateKeptClaudeBackgroundTasks(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate in this test
      { childWork: h.decoder, backgroundTasks: { restate: () => {} } as never },
      ['bash_kept_slack'],
      false,
      new Map([['bash_kept_slack', 'toolu_kept_slack']])
    )
    h.statusFeed.publishChildWork(h.sessionId, h.decoder.drain(START + 10))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 1 })
    expect(h.timers).toEqual([])
    h.frame({
      type: 'assistant',
      uuid: 'a-kept-1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Build running.' }] }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-kept-1', result: '' })
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.operationReads()).toBeGreaterThanOrEqual(1))
    expect(settled).toBe(false)

    h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'bash_kept_slack',
      tool_use_id: 'toolu_kept_slack',
      status: 'completed',
      summary: 'Done',
      uuid: 'tn-kept-slack'
    })
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 0 })
    h.frame({
      type: 'assistant',
      uuid: 'a-kept-2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Build green.' }] }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-kept-2', result: '' })
    h.notifyTurnEnd()
    expect(await endedPromise).toEqual({ outcome: 'success', message: 'Build green.' })

    // Non-Claude providers (Codex / OpenCode 2 ACP background shells) never count or hold.
    for (const provider of ['codex', 'acp'] as const) {
      const other = createSharedHarness(provider)
      const otherSend = other.openPrompt(`msg-${provider}`, 'Start shell', `u-${provider}`)
      other.statusFeed.publishChildWork(other.sessionId, [
        {
          type: 'live',
          observedAt: START,
          child: {
            handle: { idKind: 'task_id', id: `${provider}-shell-1` },
            kind: 'command',
            residency: 'background',
            state: 'working',
            description: 'dev server',
            stoppable: false
          }
        }
      ])
      expect(other.statusFeed.backgroundWork.read(other.sessionId)).toEqual({
        count: 0,
        blocking: false
      })
      other.frame({
        type: 'assistant',
        uuid: `a-${provider}`,
        message: { role: 'assistant', content: [{ type: 'text', text: `${provider} done.` }] }
      })
      other.frame({ type: 'result', subtype: 'success', uuid: `r-${provider}`, result: '' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const res = await watchBotTurnEnds(other.botHost as never, {
        waitForBackgroundWork: true
      }).next(otherSend)
      expect(res).toEqual({ outcome: 'success', message: `${provider} done.` })
    }
  })

  it('agrees across all three features on one shared fixture (excluded vs included tasks)', async () => {
    // 1. Excluded fixture: monitor, workflow, foreground, direct + timeout-wrapped worker-start and check --wait.
    const excl = createSharedHarness('claude')
    const exclSend = excl.openPrompt('msg-excl', 'Run excluded tasks', 'u-excl-1')
    excl.frame({
      type: 'assistant',
      uuid: 'a-excl-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_monitor',
            name: 'Monitor',
            input: { command: 'tail -f app.log' }
          },
          {
            type: 'tool_use',
            id: 'toolu_ws_direct',
            name: 'Bash',
            input: {
              command: 'orca orchestration worker-start --spec "a"',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_ws_timeout',
            name: 'Bash',
            input: {
              command: 'timeout 30 orca orchestration worker-start --spec "b"',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_cw_direct',
            name: 'Bash',
            input: { command: 'orca orchestration check --wait', run_in_background: true }
          },
          {
            type: 'tool_use',
            id: 'toolu_cw_timeout',
            name: 'Bash',
            input: {
              command: 'timeout --signal=KILL 60 orca orchestration check --wait',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_fg',
            name: 'Agent',
            input: { prompt: 'foreground', run_in_background: false }
          }
        ]
      }
    })
    for (const [task_id, tool_use_id, task_type, is_backgrounded] of [
      ['t_mon', 'toolu_monitor', 'local_bash', true],
      ['t_wf', undefined, 'local_workflow', true],
      ['t_ws_direct', 'toolu_ws_direct', 'local_bash', true],
      ['t_ws_timeout', 'toolu_ws_timeout', 'local_bash', true],
      ['t_cw_direct', 'toolu_cw_direct', 'local_bash', true],
      ['t_cw_timeout', 'toolu_cw_timeout', 'local_bash', true],
      ['t_fg', 'toolu_fg', 'local_agent', false]
    ] as const) {
      excl.frame({
        type: 'system',
        subtype: 'task_started',
        task_id,
        ...(tool_use_id ? { tool_use_id } : {}),
        task_type,
        is_backgrounded,
        uuid: `ts-${task_id}`
      })
    }
    excl.frame({
      type: 'assistant',
      uuid: 'a-excl-2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Excluded work launched.' }] }
    })
    excl.frame({ type: 'result', subtype: 'success', uuid: 'r-excl-1', result: '' })

    // Consumer 3 (Slack task count): 0
    expect(excl.statusFeed.backgroundWork.read(excl.sessionId)).toEqual({
      count: 0,
      blocking: false
    })
    expect(excl.emitted).toEqual([])
    // Consumer 2 (Automation hold): settles immediately without holding
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const exclResult = await watchBotTurnEnds(excl.botHost as never, {
      waitForBackgroundWork: true
    }).next(exclSend)
    expect(exclResult).toEqual({
      outcome: 'success',
      message: 'Excluded work launched.'
    })
    // Consumer 1 (Slack follow-ups): completing timeout-wrapped worker-start or check --wait never stamps originTurnItemId
    for (const [task_id, tool_use_id] of [
      ['t_ws_timeout', 'toolu_ws_timeout'],
      ['t_cw_timeout', 'toolu_cw_timeout']
    ] as const) {
      excl.frame({
        type: 'system',
        subtype: 'task_notification',
        task_id,
        tool_use_id,
        status: 'completed',
        summary: 'done',
        uuid: `tn-${task_id}`
      })
      excl.frame({ type: 'result', subtype: 'success', uuid: `r-${task_id}`, result: '' })
    }
    const exclOrigins = excl.writtenItems
      .map(({ body }) => readAgentJournalTurn(body)?.originTurnItemId)
      .filter(Boolean)
    expect(exclOrigins).toEqual([])

    // 2. Included fixture: top-level background subagent + background Bash command + nested grandchild.
    const incl = createSharedHarness('claude')
    const inclSend = incl.openPrompt('msg-incl', 'Run real background work', 'u-incl-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const inclWatch = watchBotTurnEnds(incl.botHost as never, { waitForBackgroundWork: true })
    let settled = false
    const inclPromise = inclWatch.next(inclSend).finally(() => (settled = true))
    incl.frame({
      type: 'assistant',
      uuid: 'a-incl-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_real_agent',
            name: 'Agent',
            input: { prompt: 'scan', run_in_background: true }
          },
          {
            type: 'tool_use',
            id: 'toolu_real_cmd',
            name: 'Bash',
            input: { command: 'pnpm test', run_in_background: true }
          }
        ]
      }
    })
    incl.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 't_real_agent',
      tool_use_id: 'toolu_real_agent',
      task_type: 'local_agent',
      is_backgrounded: true,
      uuid: 'ts-real-agent'
    })
    incl.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 't_real_cmd',
      tool_use_id: 'toolu_real_cmd',
      task_type: 'local_bash',
      is_backgrounded: true,
      uuid: 'ts-real-cmd'
    })
    incl.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 't_nested_grandchild',
      parent_task_id: 't_real_agent',
      task_type: 'local_bash',
      is_backgrounded: true,
      uuid: 'ts-nested'
    })
    incl.frame({
      type: 'assistant',
      uuid: 'a-incl-2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Started real work.' }] }
    })
    incl.frame({ type: 'result', subtype: 'success', uuid: 'r-incl-1', result: '' })
    incl.notifyTurnEnd()

    // Consumer 3 (Slack task count): 2 (grandchild excluded), 0 timers
    expect(incl.statusFeed.backgroundWork.read(incl.sessionId)).toEqual({
      count: 2,
      blocking: true
    })
    expect(incl.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 2 })
    expect(incl.timers).toEqual([])
    // Consumer 2 (Automation hold): holds Turn 1
    await vi.waitFor(() => expect(incl.operationReads()).toBeGreaterThanOrEqual(1))
    expect(settled).toBe(false)

    // Finish command (2 -> 1) then subagent (1 -> 0): Slack drops 2 -> 1 -> 0, Consumer 1 stamps originTurnItemId, Consumer 2 delivers Turn 2.
    incl.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 't_real_cmd',
      tool_use_id: 'toolu_real_cmd',
      status: 'completed',
      summary: 'tests passed',
      uuid: 'tn-real-cmd'
    })
    expect(incl.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 1 })
    incl.frame({ type: 'result', subtype: 'success', uuid: 'r-incl-2', result: '' })
    incl.notifyTurnEnd()

    incl.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 't_real_agent',
      tool_use_id: 'toolu_real_agent',
      status: 'completed',
      summary: 'scan done',
      uuid: 'tn-real-agent'
    })
    expect(incl.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 0 })
    incl.frame({
      type: 'assistant',
      uuid: 'a-incl-3',
      message: { role: 'assistant', content: [{ type: 'text', text: 'All real work complete.' }] }
    })
    incl.frame({ type: 'result', subtype: 'success', uuid: 'r-incl-3', result: '' })
    incl.notifyTurnEnd()

    expect(await inclPromise).toEqual({ outcome: 'success', message: 'All real work complete.' })
    const inclOrigins = incl.writtenItems
      .map(({ body }) => readAgentJournalTurn(body)?.originTurnItemId)
      .filter(Boolean)
    expect(inclOrigins.length).toBeGreaterThanOrEqual(2)
  })
})
