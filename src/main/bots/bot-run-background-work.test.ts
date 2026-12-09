import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { runJournalSqlCommand } from '../native-chat/agent-session-journal/journal-sql-command-dispatch'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import type { JournalItemAppendOptions } from '../native-chat/agent-session-journal/journal-store-contracts'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChildWorkView } from '../../shared/agent-status/child-work/agent-status-child-work-view'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { watchBotTurnEnds } from './bot-run-turn-watch'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const CLAUDE_SESSION = 'claude-session-example-1'
const NOW = 1_750_000_000_000

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

/** Drives real ClaudeChildWorkDecoder + real ClaudeJournalTranslator + real SQLite journal + watchBotTurnEnds. */
function createRunHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-bg-work-'))
  const db = new Database(join(dir, 'journal.sqlite'))
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const sessionId = 'chat-example-1'
  const epoch = 'e1'
  const target = { sessionId, epoch, ownerToken: 'owner-1' }
  const identity = {
    sessionId,
    workspaceId: 'ws-example-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'claude' as const,
    providerHandle: null
  }
  db.prepare(
    `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,0,1)`
  ).run('ws-example-1', sessionId, epoch)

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

  let clock = NOW
  const childWork = new ClaudeChildWorkDecoder()
  const liveChildren = new Map<string, AgentChildWorkView>()
  let agentRunning = true
  let operationReads = 0
  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  let emitSub: (event: Record<string, unknown>) => void = () => {}

  const writeItem = (
    itemIdentity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    opts?: Partial<JournalItemAppendOptions>
  ) => {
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
            options: {
              turnScope: AGENT_JOURNAL_THREAD_SCOPE,
              ...opts,
              fence: 1,
              observedAt: at
            }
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

  cleanups.push(() => {
    translator.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const drainChildWork = (at: number) => {
    const edges = childWork.drain(at)
    for (const edge of edges) {
      if (edge.type === 'live') {
        const { child } = edge
        liveChildren.set(child.handle.id, {
          id: child.handle.id,
          providerId: child.handle.id,
          kind: child.kind,
          state: child.state,
          membership: 'live',
          firstObservedAt: at,
          observedAt: at,
          stoppable: child.stoppable,
          invocation: { invocationId: child.handle.runId ?? child.handle.id, generation: 1 }
        })
      } else if (edge.type === 'ended') {
        liveChildren.delete(edge.handle.id)
      } else if (edge.type === 'session-ended') {
        liveChildren.clear()
      }
    }
    if (edges.length > 0) {
      emitSub({
        type: 'batch',
        batch: { items: [], submissions: [], removedItemIds: [] },
        backgroundTasks:
          liveChildren.size > 0
            ? { state: 'monitoring', children: [...liveChildren.values()] }
            : null
      })
    }
  }

  const admitPrompt = (clientMessageId: string, text: string, providerUuid: string) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    }
    const fingerprint = agentSessionSendBodyFingerprint(sessionId, body)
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
            providerIdentity: { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: providerUuid },
            fence: 1
          }
        },
        clock++
      )
    )
    return { sessionId, clientMessageId, fingerprint }
  }

  /** Deliver one Claude SDK frame in the exact host order: childWork.observe -> translator.handle -> drainChildWork. */
  const frame = (
    message: Record<string, unknown>,
    opts?: { startsTurn?: boolean; clientMessageId?: string }
  ) => {
    const at = clock++
    const withSession = { session_id: CLAUDE_SESSION, ...message }
    childWork.observe(withSession, translator.childToolOwner)
    translator.handle({
      type: 'message',
      sessionId,
      message: withSession,
      observedAt: at,
      ...(opts?.startsTurn ? { startsTurn: true } : {}),
      ...(opts?.clientMessageId ? { clientMessageId: opts.clientMessageId } : {})
    })
    // Mirrors publishChildWorkAfterWrites: child work updates after journal writes commit.
    drainChildWork(at)
  }

  const openRunPrompt = (clientMessageId = 'run-msg-1', prompt = 'Run weekly check') => {
    const send = admitPrompt(clientMessageId, prompt, 'u-turn-1')
    frame(
      {
        type: 'user',
        uuid: 'u-turn-1',
        parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: prompt }] }
      },
      { startsTurn: true, clientMessageId }
    )
    return send
  }

  const notifyTurnEnd = () => emitCompletion({ type: 'completion', completion: { sessionId } })

  const host = {
    subscribeTurnCompletions: (listener: { emit: typeof emitCompletion }) => {
      emitCompletion = listener.emit
      return () => {}
    },
    subscribe: async (listener: { emit: typeof emitSub }) => {
      emitSub = listener.emit
      return () => {}
    },
    currentWork: async () => null,
    reads: { readChildWork: () => [...liveChildren.values()] },
    agentRunning: () => agentRunning,
    journalReads: async () => ({
      ...reads,
      operationWindow: async (anchors: Parameters<typeof reads.operationWindow>[0]) => {
        operationReads += 1
        return reads.operationWindow(anchors)
      }
    })
  }

  return {
    db,
    dir,
    target,
    sessionId,
    host,
    frame,
    openRunPrompt,
    notifyTurnEnd,
    liveChildren,
    emitSub: (event: Record<string, unknown>) => emitSub(event),
    readsCount: () => operationReads,
    setAgentExited: () => {
      agentRunning = false
      childWork.clear()
      drainChildWork(clock++)
    },
    steerIntoTurn: (turnUuid: string, clientMessageId: string, text: string) => {
      const turnIdentity = claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnUuid)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text }]
      }
      const fingerprint = agentSessionSendBodyFingerprint(sessionId, body)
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
              providerIdentity: {
                provider: 'claude',
                sessionId: CLAUDE_SESSION,
                uuid: `u-${clientMessageId}`
              },
              answeredInTurn: { turn: turnIdentity, via: 'steer' },
              fence: 1
            }
          },
          clock++
        )
      )
      notifyTurnEnd()
    }
  }
}

function makeDeliveryDeps() {
  const posted: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every delivery method called for channel posts
  const deps = {
    sendToChat: async (_bot: unknown, _home: unknown, text: string) => {
      posted.push(text)
    },
    noteToChat: async (_bot: unknown, _home: unknown, note: { text: string }) => {
      posted.push(note.text)
    },
    homeOf: () => ({ kind: 'owner' as const }),
    postAsBot: async (_bot: unknown, body: { text: string }) => {
      posted.push(body.text)
      return { ok: true as const, value: {} }
    },
    cloudSignedOut: () => false,
    noteToRun: async () => {},
    replyInThread: async () => ({ ok: true as const, value: {} }),
    turnForOf: async () => 'owner' as const,
    notifyOwner: () => {},
    appFocused: () => false
  } as unknown as BotRunDeliveryDependencies
  const deliver = (ended: BotRunResult['ended']) =>
    deliverBotRunResult(deps, {
      automation: { id: 'auto-1', name: 'Weekly check', dtstart: NOW },
      run: { id: 'run-1', trigger: 'scheduled' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only id, name, and agent on bot
      bot: { id: 'bot-1', name: 'Helper', agent: 'claude' } as BotRunResult['bot'],
      target: { runsIn: 'new', resultsTo: { channel: 'C0EXAMPLE' }, letBotReact: false },
      sessionId: 'chat-example-1',
      ended
    })
  return { posted, deliver }
}

describe('bot automation runs with late Claude background work', () => {
  it('holds Turn 1 while a background subagent runs and delivers Turn 2 report once', async () => {
    const h = createRunHarness()
    const send = h.openRunPrompt()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never)
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    // Turn 1 launches a background subagent and finishes with interim text.
    h.frame({
      type: 'assistant',
      uuid: 'a-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_agent_1',
            name: 'Agent',
            input: { prompt: 'Check metrics', run_in_background: true }
          }
        ]
      }
    })
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent_bg_1',
      tool_use_id: 'toolu_agent_1',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Check metrics',
      uuid: 'ts-agent-1'
    })
    h.frame({
      type: 'assistant',
      uuid: 'a-2',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Started background subagent; still running.' }]
      }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-1', result: '' })
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(2))

    // Still running in background: must NOT settle on Turn 1's interim text.
    expect(settled).toBe(false)

    // Repeated progress ticks on the same live child do not trigger extra journal reads.
    const readsBeforeTicks = h.readsCount()
    for (let i = 0; i < 4; i += 1) {
      h.frame({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'agent_bg_1',
        tool_use_id: 'toolu_agent_1',
        usage: { total_tokens: 1000 * (i + 1) },
        uuid: `tp-${i}`
      })
    }
    await new Promise((r) => setTimeout(r, 20))
    expect(h.readsCount()).toBe(readsBeforeTicks)
    expect(settled).toBe(false)

    // Subagent finishes -> task_notification opens Turn 2 -> Turn 2 writes final report.
    h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_bg_1',
      tool_use_id: 'toolu_agent_1',
      status: 'completed',
      summary: 'Metrics healthy',
      uuid: 'tn-agent-1'
    })
    h.frame({
      type: 'assistant',
      uuid: 'a-3',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Weekly report: all 12 checks green.' }]
      }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-2', result: '' })
    h.notifyTurnEnd()

    const ended = await endedPromise
    expect(ended).toEqual({
      outcome: 'success',
      message: 'Weekly report: all 12 checks green.'
    })

    const { posted, deliver } = makeDeliveryDeps()
    const completion = await deliver(ended)
    expect(completion.status).toBe('completed')
    expect(completion.error).toBeUndefined()
    expect(completion.outputSnapshot?.content).toBe('Weekly report: all 12 checks green.')
    expect(posted).toEqual(['Weekly report: all 12 checks green.'])
  })

  it('handles real Claude background command order (task_updated then task_notification) with one delivery', async () => {
    const h = createRunHarness()
    const send = h.openRunPrompt('run-cmd-1', 'Run build')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never)
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    // Turn 1 starts a background Bash command and ends.
    h.frame({
      type: 'assistant',
      uuid: 'a-cmd-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_bash_1',
            name: 'Bash',
            input: { command: 'pnpm build', run_in_background: true }
          }
        ]
      }
    })
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bash_bg_1',
      tool_use_id: 'toolu_bash_1',
      task_type: 'local_bash',
      is_backgrounded: true,
      description: 'pnpm build',
      uuid: 'ts-bash-1'
    })
    h.frame({
      type: 'assistant',
      uuid: 'a-cmd-2',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Build is still running in the background.' }]
      }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-cmd-1', result: '' })
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(2))
    expect(settled).toBe(false)

    // Real Claude order: task_updated(completed) arrives BEFORE task_notification.
    // ClaudeChildWorkDecoder clears the live command here, while ClaudeBackgroundTaskRows
    // synchronously opens Turn 2 with originTurnItemId = Turn 1 so the run stays held.
    h.frame({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'bash_bg_1',
      patch: { status: 'completed', end_time: NOW + 5_000 },
      uuid: 'tu-bash-1'
    })
    expect(h.liveChildren.size).toBe(0)
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(3))
    expect(settled).toBe(false)

    // 5ms later task_notification arrives, followed by Turn 2's report.
    h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'bash_bg_1',
      tool_use_id: 'toolu_bash_1',
      status: 'completed',
      summary: 'Build succeeded',
      uuid: 'tn-bash-1'
    })
    h.frame({
      type: 'assistant',
      uuid: 'a-cmd-3',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Build finished cleanly in 14s.' }]
      }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-cmd-2', result: '' })
    h.notifyTurnEnd()

    const ended = await endedPromise
    expect(ended).toEqual({
      outcome: 'success',
      message: 'Build finished cleanly in 14s.'
    })

    const { posted, deliver } = makeDeliveryDeps()
    const completion = await deliver(ended)
    expect(completion.status).toBe('completed')
    expect(completion.outputSnapshot?.content).toBe('Build finished cleanly in 14s.')
    expect(posted).toEqual(['Build finished cleanly in 14s.'])
  })

  it('settles at awake-time cap expiry with Turn 1 prose and non-fatal notice, ignoring sleep', async () => {
    vi.useFakeTimers()
    let awake = 0
    const h = createRunHarness()
    const send = h.openRunPrompt('run-cap-1', 'Long check')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, {
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    h.frame({
      type: 'assistant',
      uuid: 'a-cap-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_hang',
            name: 'Agent',
            input: { prompt: 'Slow task', run_in_background: true }
          }
        ]
      }
    })
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent_hang',
      tool_use_id: 'toolu_hang',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Slow task',
      uuid: 'ts-hang'
    })
    h.frame({
      type: 'assistant',
      uuid: 'a-cap-2',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Initial check done; deep scan running.' }]
      }
    })
    h.frame({ type: 'result', subtype: 'success', uuid: 'r-cap-1', result: '' })
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    // Wall timers advance 2 minutes while awake clock stays at 30s (machine slept): must NOT expire.
    awake = 30_000
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).toBe(false)

    // Awake clock reaches the 60s cap: settles with Turn 1 prose + backgroundTimedOut flag.
    awake = 60_000
    await vi.advanceTimersByTimeAsync(35_000)
    const ended = await endedPromise
    expect(ended).toEqual({
      outcome: 'success',
      message: 'Initial check done; deep scan running.',
      backgroundTimedOut: true
    })

    const { posted, deliver } = makeDeliveryDeps()
    const completion = await deliver(ended)
    expect(completion.status).toBe('completed')
    expect(completion.outputSnapshot?.content).toBe('Initial check done; deep scan running.')
    expect(completion.error).toMatch(/Background work did not finish within 30 minutes/)
    expect(posted).toEqual(['Initial check done; deep scan running.'])
  })

  it('finishes a run with no background work unchanged, excludes monitors, and does not extend on person steer', async () => {
    // 1. Plain run with no background work finishes at Turn 1 unchanged.
    const plain = createRunHarness()
    const plainSend = plain.openRunPrompt('run-plain', 'Quick status')
    plain.frame({
      type: 'assistant',
      uuid: 'a-plain',
      message: { role: 'assistant', content: [{ type: 'text', text: 'All good.' }] }
    })
    plain.frame({ type: 'result', subtype: 'success', uuid: 'r-plain', result: '' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    expect(await watchBotTurnEnds(plain.host as never).next(plainSend)).toEqual({
      outcome: 'success',
      message: 'All good.'
    })

    // 2. Monitor-only background work does not hold the run.
    const mon = createRunHarness()
    const monSend = mon.openRunPrompt('run-mon', 'Watch CI')
    mon.liveChildren.set('mon-1', {
      id: 'mon-1',
      providerId: 'mon-1',
      kind: 'monitor',
      state: 'monitoring',
      membership: 'live',
      firstObservedAt: NOW,
      observedAt: NOW,
      stoppable: true,
      invocation: { invocationId: 'toolu_mon', generation: 1 }
    })
    mon.frame({
      type: 'assistant',
      uuid: 'a-mon',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Watching CI now.' }] }
    })
    mon.frame({ type: 'result', subtype: 'success', uuid: 'r-mon', result: '' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    expect(await watchBotTurnEnds(mon.host as never).next(monSend)).toEqual({
      outcome: 'success',
      message: 'Watching CI now.'
    })

    // 3. A person steering into Turn 2 does not extend or leak into the automation result.
    const steered = createRunHarness()
    const steeredSend = steered.openRunPrompt('run-steered', 'Check alerts')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(steered.host as never)
    const steeredPromise = watch.next(steeredSend)
    steered.frame({
      type: 'assistant',
      uuid: 'a-st-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_st',
            name: 'Agent',
            input: { prompt: 'Scan', run_in_background: true }
          }
        ]
      }
    })
    steered.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'agent_st',
      tool_use_id: 'toolu_st',
      task_type: 'local_agent',
      is_backgrounded: true,
      description: 'Scan',
      uuid: 'ts-st'
    })
    steered.frame({
      type: 'assistant',
      uuid: 'a-st-2',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Started alert scan.' }] }
    })
    steered.frame({ type: 'result', subtype: 'success', uuid: 'r-st-1', result: '' })
    steered.notifyTurnEnd()
    await vi.waitFor(() => expect(steered.readsCount()).toBeGreaterThanOrEqual(2))

    // Subagent finishes and opens Turn 2, then a person steers into Turn 2.
    steered.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_st',
      tool_use_id: 'toolu_st',
      status: 'completed',
      summary: 'Scan done',
      uuid: 'tn-st'
    })
    steered.steerIntoTurn('tn-st', 'person-steer', 'Also check my personal calendar')
    expect(await steeredPromise).toEqual({
      outcome: 'success',
      message: 'Started alert scan.'
    })
  })

  it('handles descendant failure, NO_REPLY silence, empty Turn 2 fallback, and agent exit', async () => {
    const startWithSubagent = async (id: string, turn1Text: string) => {
      const h = createRunHarness()
      const send = h.openRunPrompt(`run-${id}`, `Run ${id}`)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const ended = watchBotTurnEnds(h.host as never).next(send)
      h.frame({
        type: 'assistant',
        uuid: `a-${id}-1`,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: `toolu_${id}`,
              name: 'Agent',
              input: { prompt: id, run_in_background: true }
            }
          ]
        }
      })
      h.frame({
        type: 'system',
        subtype: 'task_started',
        task_id: `agent_${id}`,
        tool_use_id: `toolu_${id}`,
        task_type: 'local_agent',
        is_backgrounded: true,
        description: id,
        uuid: `ts-${id}`
      })
      h.frame({
        type: 'assistant',
        uuid: `a-${id}-2`,
        message: { role: 'assistant', content: [{ type: 'text', text: turn1Text }] }
      })
      h.frame({ type: 'result', subtype: 'success', uuid: `r-${id}-1`, result: '' })
      h.notifyTurnEnd()
      await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(2))
      return { h, ended }
    }

    // 1. Failed Turn 2 fails the run.
    const failed = await startWithSubagent('fail', 'Working on check.')
    failed.h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_fail',
      tool_use_id: 'toolu_fail',
      status: 'completed',
      summary: 'Done',
      uuid: 'tn-fail'
    })
    failed.h.frame({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      uuid: 'r-fail-2',
      result: 'boom'
    })
    failed.h.notifyTurnEnd()
    expect(await failed.ended).toMatchObject({ outcome: 'failure' })

    // 2. NO_REPLY in Turn 2 silences the run.
    const quiet = await startWithSubagent('quiet', 'Checking for alerts.')
    quiet.h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_quiet',
      tool_use_id: 'toolu_quiet',
      status: 'completed',
      summary: 'Nothing found',
      uuid: 'tn-quiet'
    })
    quiet.h.frame({
      type: 'assistant',
      uuid: 'a-quiet-3',
      message: { role: 'assistant', content: [{ type: 'text', text: 'NO_REPLY' }] }
    })
    quiet.h.frame({ type: 'result', subtype: 'success', uuid: 'r-quiet-2', result: '' })
    quiet.h.notifyTurnEnd()
    const quietEnd = await quiet.ended
    expect(quietEnd).toEqual({ outcome: 'success', message: 'NO_REPLY' })
    const quietDelivery = makeDeliveryDeps()
    const quietCompletion = await quietDelivery.deliver(quietEnd)
    expect(quietCompletion).toEqual({ status: 'completed', outputSnapshot: null })
    expect(quietDelivery.posted).toEqual([])

    // 3. Empty Turn 2 falls back to Turn 1 prose.
    const empty = await startWithSubagent('empty', 'Started background audit.')
    empty.h.frame({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent_empty',
      tool_use_id: 'toolu_empty',
      status: 'completed',
      summary: 'Audit complete',
      uuid: 'tn-empty'
    })
    empty.h.frame({ type: 'result', subtype: 'success', uuid: 'r-empty-2', result: '' })
    empty.h.notifyTurnEnd()
    expect(await empty.ended).toEqual({ outcome: 'success', message: 'Started background audit.' })

    // 4. Agent exit mid-wait settles with Turn 1 prose.
    const exited = await startWithSubagent('exit', 'Running diagnostics.')
    exited.h.setAgentExited()
    expect(await exited.ended).toEqual({ outcome: 'success', message: 'Running diagnostics.' })
  })
})
