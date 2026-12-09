import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { ClaudeTaskInvocations } from '../claude/background-tasks/claude-task-invocations'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { restateKeptClaudeBackgroundTasks } from '../claude/relay/claude-kept-background-tasks'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { createStructuredAgentSessionHostStatusFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-host-status-feed'
import { chatPaneKey, watchChatNews, type ConversationChat } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-events'
import type { ExternalConversationHost } from './external-conversation-host'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import { conversationWorkerActivities } from './external-conversation-workers'

const START = 1_800_000_000_000
const CLAUDE_SESSION = 'claude-shared-1'
const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

const started = (
  task_id: string,
  task_type: string,
  is_backgrounded: boolean,
  extra: Record<string, unknown> = {}
) => ({
  type: 'system',
  subtype: 'task_started',
  task_id,
  task_type,
  is_backgrounded,
  uuid: `ts-${task_id}`,
  ...extra
})

const ended = (task_id: string, tool_use_id?: string) => ({
  type: 'system',
  subtype: 'task_notification',
  task_id,
  ...(tool_use_id ? { tool_use_id } : {}),
  status: 'completed',
  summary: `${task_id} done`,
  uuid: `tn-${task_id}`
})

const toolCall = (id: string, name: string, input: Record<string, unknown>) => ({
  type: 'tool_use',
  id,
  name,
  input
})

/** Wires real ClaudeChildWorkDecoder + AgentHookServer + StatusFeed signal + watchChatNews/ChatTurns + ClaudeJournalTranslator. */
function createHarness() {
  const sessionId = 'sess-shared-claude'
  const location = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceId: 'wt-1',
    workspaceKind: 'git-worktree'
  } as const
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: 'T9ACME:C9PAY:1800000000.000100:U9AGENT',
    sessionId,
    agent: 'claude',
    paneKey: chatPaneKey(sessionId),
    bot: { kind: 'bot', botId: 'agent-patch' },
    createdAt: START
  }
  const linked = { workspace: { worktreeId: 'wt-1', sshHostId: null }, link }
  let clock = START
  const server = new AgentHookServer()
  const decoder = new ClaudeChildWorkDecoder(
    new ClaudeTaskInvocations(undefined, (id) => id === 'toolu_mon')
  )
  const sessions = new Map([
    [
      sessionId,
      {
        params: { provider: 'claude' as const, location },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness does not exercise journal reads on statusFeed
        journal: {} as never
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
        publishChildWork: (subject, ev, p, auth) =>
          server.ingestStructuredChildWork(subject, ev, p, auth),
        readChildWork: (subject) => server.getStructuredChildWorkViews(subject),
        readChildWorkRecords: (subject) => server.getStructuredChildWork(subject),
        readChildWorkHandles: (subject) => server.getStructuredChildWorkHandles(subject),
        readCommandDetail: (subject, id) => server.getStructuredCommandDetail(subject, id)
      }
    })
  })

  const origins: string[] = []
  const translator = createClaudeJournalTranslator({
    sink: {
      appendItem: (_id, body) => {
        const origin = readAgentJournalTurn(body)?.originTurnItemId
        if (origin) {
          origins.push(origin)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })

  const workersRead = vi.fn(async () => new Map([[sessionId, []]]))
  const emitted: ConversationEvent[] = []
  let timers = 0
  const chats = new ChatTurns({
    setTimer: () => ((timers += 1), { cancel: () => {} }),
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

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat stub wires only subscribeBackgroundWork for watchChatNews
  const chat = {
    subscribeTurnCompletions: () => () => {},
    reads: { subscribeBackgroundWork: statusFeed.backgroundWork.subscribe }
  } as unknown as ConversationChat
  const releaseNews = watchChatNews(
    { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
    (news) => chats.news(news)
  )
  cleanups.push(() => {
    releaseNews()
    translator.dispose()
  })

  const frame = (msg: Record<string, unknown>, opts?: { startsTurn?: boolean }) => {
    const at = clock++
    const withSession = { session_id: CLAUDE_SESSION, ...msg }
    decoder.observe(withSession, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message: withSession,
      observedAt: at,
      ...(opts?.startsTurn ? { startsTurn: true } : {})
    })
    const edges = decoder.drain(at)
    if (edges.length > 0) {
      statusFeed.publishChildWork(sessionId, edges)
    }
  }

  return {
    sessionId,
    link,
    decoder,
    statusFeed,
    chats,
    emitted,
    origins,
    workersRead,
    frame,
    timers: () => timers
  }
}

describe('shared live background-work signal across Slack task counts, blocking state, and follow-up provenance', () => {
  it('drops Slack count 2 -> 1 -> 0 instantly on untracked/tracked chats with 0 timers and 0 wakes or DB reads on progress ticks', async () => {
    const h = createHarness()
    let wakes = 0
    h.statusFeed.backgroundWork.subscribe(() => (wakes += 1), h.sessionId)

    h.frame({
      type: 'assistant',
      uuid: 'a-1',
      message: {
        role: 'assistant',
        content: [
          toolCall('toolu_a1', 'Agent', { prompt: 'sub1', run_in_background: true }),
          toolCall('toolu_a2', 'Agent', { prompt: 'sub2', run_in_background: true })
        ]
      }
    })
    h.frame(started('agent_1', 'local_agent', true, { tool_use_id: 'toolu_a1' }))
    h.frame(started('agent_2', 'local_agent', true, { tool_use_id: 'toolu_a2' }))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 2 })
    expect(h.timers()).toBe(0)

    await h.chats.workers.check(h.link.paneKey, 'turn-ended')
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers()).toBe(0)

    const wakesBefore = wakes
    const emittedBefore = h.emitted.length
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
    expect(wakes).toBe(wakesBefore)
    expect(h.emitted).toHaveLength(emittedBefore)
    expect(h.workersRead).toHaveBeenCalledTimes(1)

    h.frame(ended('agent_1', 'toolu_a1'))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 1 })
    h.frame(ended('agent_2', 'toolu_a2'))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', open: 0, active: 0, tasks: 0 })
    expect(h.workersRead).toHaveBeenCalledTimes(1)
    expect(h.timers()).toBe(0)
  })

  it('keeps counting a kept-restart background Bash command with no launch info and agrees on shared fixture rules', () => {
    const h = createHarness()
    // True kept-restart Bash command (no task_type, no launch map, no prior tool_use) counts and blocks.
    restateKeptClaudeBackgroundTasks(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate in this test
      { childWork: h.decoder, backgroundTasks: { restate: () => {} } as never },
      ['bash_kept'],
      false
    )
    h.statusFeed.publishChildWork(h.sessionId, h.decoder.drain(START + 10))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 1, blocking: true })
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 1 })
    h.frame(ended('bash_kept'))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 0 })

    // Shared fixture: monitor, direct + wrapped worker-start, foreground, nested grandchild, check --wait (PowerShell), workflow, and real background work.
    h.frame(
      {
        type: 'user',
        uuid: 'u-1',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'go' }] }
      },
      { startsTurn: true }
    )
    h.frame({
      type: 'assistant',
      uuid: 'a-tools',
      message: {
        role: 'assistant',
        content: [
          toolCall('toolu_mon', 'Monitor', { command: 'tail -f app.log' }),
          toolCall('toolu_ws', 'Bash', {
            command: 'orca orchestration worker-start --spec "a"',
            run_in_background: true
          }),
          toolCall('toolu_ws_wrap', 'Bash', {
            command: 'timeout 30 orca orchestration worker-start --spec "b"',
            run_in_background: true
          }),
          toolCall('toolu_fg', 'Agent', { prompt: 'fg', run_in_background: false }),
          toolCall('toolu_cw_ps', 'PowerShell', {
            command: 'timeout 60 orca orchestration check --wait',
            run_in_background: true
          }),
          toolCall('toolu_agent', 'Agent', { prompt: 'scan', run_in_background: true }),
          toolCall('toolu_cmd', 'Bash', { command: 'pnpm test', run_in_background: true })
        ]
      }
    })
    h.frame(started('t_mon', 'local_bash', true, { tool_use_id: 'toolu_mon' }))
    h.frame(started('t_ws', 'local_bash', true, { tool_use_id: 'toolu_ws' }))
    h.frame(started('t_ws_wrap', 'local_bash', true, { tool_use_id: 'toolu_ws_wrap' }))
    h.frame(started('t_fg', 'local_agent', false, { tool_use_id: 'toolu_fg' }))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 0, blocking: false })

    // check --wait (PowerShell) and local_workflow block without adding to Slack task count.
    h.frame(started('t_cw_ps', 'local_bash', true, { tool_use_id: 'toolu_cw_ps' }))
    h.frame(started('t_wf', 'local_workflow', true))
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-1', result: '' })
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 0, blocking: true })

    // Wrapped worker-start completion does NOT stamp originTurnItemId.
    h.frame(ended('t_ws_wrap', 'toolu_ws_wrap'))
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-ws', result: '' })
    expect(h.origins).toEqual([])

    // check --wait completion DOES stamp originTurnItemId; workflow still blocks until it ends.
    h.frame(ended('t_cw_ps', 'toolu_cw_ps'))
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-2', result: '' })
    expect(new Set(h.origins).size).toBe(1)
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 0, blocking: true })
    h.frame(ended('t_wf'))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 0, blocking: false })

    // Top-level background subagent + Bash command count 2 (nested grandchild excluded) and drop 2 -> 1 -> 0.
    h.frame(started('t_agent', 'local_agent', true, { tool_use_id: 'toolu_agent' }))
    h.frame(started('t_cmd', 'local_bash', true, { tool_use_id: 'toolu_cmd' }))
    h.frame(started('t_nested', 'local_bash', true, { parent_task_id: 't_agent' }))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 2, blocking: true })
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 2 })
    h.frame(ended('t_cmd', 'toolu_cmd'))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 1 })
    h.frame(ended('t_agent', 'toolu_agent'))
    expect(h.emitted.at(-1)).toMatchObject({ kind: 'workers', tasks: 0 })
  })

  it('shows no task count for a paused bot thread with a live background task', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
    cleanups.push(() => vi.useRealTimers())
    const h = createHarness()
    const folder = { id: 'folder-paused-1', externalConversations: [h.link] }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === folder.id ? folder : undefined),
      updateFolderWorkspace: () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test chat stub exposes only the seam watch methods
    const chat = {
      publishedWork: () => undefined,
      subscribeTurnCompletions: () => () => {},
      reads: { subscribeBackgroundWork: h.statusFeed.backgroundWork.subscribe }
    } as unknown as ConversationChat
    const host: ExternalConversationHost = {
      chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} },
      bots: {
        refusal: () => 'bot_paused',
        open: async () => ({ worktreeId: folder.id, sessionId: h.sessionId, agent: 'claude' }),
        workLinks: async () => []
      },
      workers: {
        read: async () => new Map(),
        readTasks: (ids) =>
          new Map(ids.map((id) => [id, h.statusFeed.backgroundWork.read(id).count]))
      }
    }
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => {
        throw new Error('unused in watch-only test')
      }),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {}
    })
    const seen: (ConversationSnapshot | ConversationEvent)[] = []
    const release = seam.watch(host, (ev) => seen.push(ev))
    cleanups.push(() => {
      release()
      seam.dispose('connectors_disabled')
    })

    h.frame(started('paused_t1', 'local_agent', true))
    await vi.waitFor(() => expect(seen.some((e) => e.kind === 'workers')).toBe(true))
    h.frame(started('paused_t2', 'local_agent', true))

    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toEqual({ count: 2, blocking: true })
    const workerEvents = seen.filter((e) => e.kind === 'workers')
    expect(workerEvents.every((e) => e.tasks === 0)).toBe(true)
    const snapshots: ConversationSnapshot[] = []
    const releaseSecond = seam.watch(host, (ev) => {
      if (ev.kind === 'snapshot') {
        snapshots.push(ev)
      }
    })
    releaseSecond()
    expect(snapshots[0]?.conversations[0]?.workers?.tasks ?? 0).toBe(0)
  })
})
