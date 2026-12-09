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

const assistantText = (uuid: string, text: string) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})

const bgToolUse = (
  uuid: string,
  id: string,
  name: 'Agent' | 'Bash',
  input: Record<string, unknown>
) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }
})

const taskStarted = (
  taskId: string,
  toolUseId: string,
  taskType: 'local_agent' | 'local_bash'
) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: taskId,
  tool_use_id: toolUseId,
  task_type: taskType,
  is_backgrounded: true,
  description: taskId,
  uuid: `ts-${taskId}`
})

const taskNotif = (uuid: string, taskId: string, toolUseId: string, summary = 'Done') => ({
  type: 'system',
  subtype: 'task_notification',
  task_id: taskId,
  tool_use_id: toolUseId,
  status: 'completed',
  summary,
  uuid
})

const successResult = (uuid: string) => ({ type: 'result', subtype: 'success', uuid, result: '' })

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
  let operationReads = 0
  let bgBatches = 0
  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  let emitSub: (event: Record<string, unknown>) => void = () => {}

  const emitBackgroundBatch = () => {
    bgBatches += 1
    emitSub({
      type: 'batch',
      batch: { items: [], submissions: [], removedItemIds: [] },
      backgroundTasks:
        liveChildren.size > 0 ? { state: 'monitoring', children: [...liveChildren.values()] } : null
    })
  }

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
      emitBackgroundBatch()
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

  /** Deliver one Claude SDK frame in host order: childWork.observe -> translator.handle -> drainChildWork. */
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
    drainChildWork(at)
  }

  const openUserTurn = (
    clientMessageId = 'run-msg-1',
    prompt = 'Run weekly check',
    providerUuid = 'u-turn-1'
  ) => {
    const send = admitPrompt(clientMessageId, prompt, providerUuid)
    frame(
      {
        type: 'user',
        uuid: providerUuid,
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
    sessionAgent: () => 'claude' as const,
    reads: { readChildWork: () => [...liveChildren.values()] },
    journalReads: async () => ({
      ...reads,
      operationWindow: async (anchors: Parameters<typeof reads.operationWindow>[0]) => {
        operationReads += 1
        return reads.operationWindow(anchors)
      }
    })
  }

  return {
    host,
    frame,
    openRunPrompt: openUserTurn,
    openUserTurn,
    notifyTurnEnd,
    liveChildren,
    emitBackgroundBatch,
    bgBatchCount: () => bgBatches,
    readsCount: () => operationReads,
    launchSubagentTurn: (id: string, turn1Text: string) => {
      frame(bgToolUse(`a-${id}-1`, `toolu_${id}`, 'Agent', { prompt: id, run_in_background: true }))
      frame(taskStarted(`agent_${id}`, `toolu_${id}`, 'local_agent'))
      frame(assistantText(`a-${id}-2`, turn1Text))
      frame(successResult(`r-${id}-1`))
    },
    setAgentExited: () => {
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

describe('automation runs with late Claude background work', () => {
  it('holds Turn 1 while a background subagent runs and delivers Turn 2 report once', async () => {
    const h = createRunHarness()
    const send = h.openRunPrompt()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    h.launchSubagentTurn('bg1', 'Started background subagent; still running.')
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(1))
    expect(settled).toBe(false)

    // Subagent finishes -> task_notification opens Turn 2 -> Turn 2 writes final report.
    h.frame(taskNotif('tn-bg1', 'agent_bg1', 'toolu_bg1', 'Metrics healthy'))
    h.frame(assistantText('a-bg1-3', 'Weekly report: all 12 checks green.'))
    h.frame(successResult('r-bg1-2'))
    h.notifyTurnEnd()

    const ended = await endedPromise
    expect(ended).toEqual({ outcome: 'success', message: 'Weekly report: all 12 checks green.' })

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
    const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    h.frame(
      bgToolUse('a-cmd-1', 'toolu_bash_1', 'Bash', {
        command: 'pnpm build',
        run_in_background: true
      })
    )
    h.frame(taskStarted('bash_bg_1', 'toolu_bash_1', 'local_bash'))
    h.frame(assistantText('a-cmd-2', 'Build is still running in the background.'))
    h.frame(successResult('r-cmd-1'))
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(1))
    expect(settled).toBe(false)

    // Real Claude order: task_updated(completed) clears live child and synchronously opens Turn 2.
    const readsBeforeUpdate = h.readsCount()
    h.frame({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'bash_bg_1',
      patch: { status: 'completed', end_time: NOW + 5_000 },
      uuid: 'tu-bash-1'
    })
    expect(h.liveChildren.size).toBe(0)
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThan(readsBeforeUpdate))
    expect(settled).toBe(false)

    h.frame(taskNotif('tn-bash-1', 'bash_bg_1', 'toolu_bash_1', 'Build succeeded'))
    h.frame(assistantText('a-cmd-3', 'Build finished cleanly in 14s.'))
    h.frame(successResult('r-cmd-2'))
    h.notifyTurnEnd()

    const ended = await endedPromise
    expect(ended).toEqual({ outcome: 'success', message: 'Build finished cleanly in 14s.' })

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
      waitForBackgroundWork: true,
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    h.launchSubagentTurn('hang', 'Initial check done; deep scan running.')
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    // Wall timers advance 2 minutes while awake clock stays at 30s (machine slept): must NOT expire.
    awake = 30_000
    await vi.advanceTimersByTimeAsync(120_000)
    expect(settled).toBe(false)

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

  it('preserves a failed descendant turn outcome at cap expiry while another child stays live', async () => {
    vi.useFakeTimers()
    let awake = 0
    const h = createRunHarness()
    const send = h.openRunPrompt('run-cap-fail', 'Dual scan')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, {
      waitForBackgroundWork: true,
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))

    // Turn 1 launches two background subagents and settles.
    h.frame(
      bgToolUse('a-cf-1', 'toolu_cf_a', 'Agent', { prompt: 'scan A', run_in_background: true })
    )
    h.frame(
      bgToolUse('a-cf-2', 'toolu_cf_b', 'Agent', { prompt: 'scan B', run_in_background: true })
    )
    h.frame(taskStarted('agent_cf_a', 'toolu_cf_a', 'local_agent'))
    h.frame(taskStarted('agent_cf_b', 'toolu_cf_b', 'local_agent'))
    h.frame(assistantText('a-cf-3', 'Started both scans.'))
    h.frame(successResult('r-cf-1'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    // First child finishes and Turn 2 fails, while the second child stays live.
    h.frame(taskNotif('tn-cf-a', 'agent_cf_a', 'toolu_cf_a', 'scan A done'))
    h.frame({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      uuid: 'r-cf-2',
      result: 'scan A failed'
    })
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.liveChildren.size).toBe(1)
    expect(settled).toBe(false)

    // Cap expires while the second child is still live: failed Turn 2 outcome must be preserved.
    awake = 60_000
    await vi.advanceTimersByTimeAsync(35_000)
    expect(await endedPromise).toMatchObject({ outcome: 'failure' })
  })

  it('finishes a run with no background work unchanged, excludes monitors, and excludes person steers', async () => {
    const plain = createRunHarness()
    const plainSend = plain.openRunPrompt('run-plain', 'Quick status')
    plain.frame(assistantText('a-plain', 'All good.'))
    plain.frame(successResult('r-plain'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const plainRes = await watchBotTurnEnds(plain.host as never, {
      waitForBackgroundWork: true
    }).next(plainSend)
    expect(plainRes).toEqual({ outcome: 'success', message: 'All good.' })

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
    mon.frame(assistantText('a-mon', 'Watching CI now.'))
    mon.frame(successResult('r-mon'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const monRes = await watchBotTurnEnds(mon.host as never, {
      waitForBackgroundWork: true
    }).next(monSend)
    expect(monRes).toEqual({ outcome: 'success', message: 'Watching CI now.' })

    const steered = createRunHarness()
    const steeredSend = steered.openRunPrompt('run-steered', 'Check alerts')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const steeredPromise = watchBotTurnEnds(steered.host as never, {
      waitForBackgroundWork: true
    }).next(steeredSend)
    steered.launchSubagentTurn('st', 'Started alert scan.')
    steered.notifyTurnEnd()
    await vi.waitFor(() => expect(steered.readsCount()).toBeGreaterThanOrEqual(1))

    steered.frame(taskNotif('tn-st', 'agent_st', 'toolu_st', 'Scan done'))
    steered.steerIntoTurn('tn-st', 'person-steer', 'Also check my personal calendar')
    expect(await steeredPromise).toEqual({ outcome: 'success', message: 'Started alert scan.' })
  })

  it('handles descendant failure, NO_REPLY silence, empty Turn 2 fallback, and agent exit', async () => {
    const startWithSubagent = async (id: string, turn1Text: string) => {
      const h = createRunHarness()
      const send = h.openRunPrompt(`run-${id}`, `Run ${id}`)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const ended = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true }).next(send)
      h.launchSubagentTurn(id, turn1Text)
      h.notifyTurnEnd()
      await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(1))
      return { h, ended }
    }

    const failed = await startWithSubagent('fail', 'Working on check.')
    failed.h.frame(taskNotif('tn-fail', 'agent_fail', 'toolu_fail'))
    failed.h.frame({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      uuid: 'r-fail-2',
      result: 'boom'
    })
    failed.h.notifyTurnEnd()
    expect(await failed.ended).toMatchObject({ outcome: 'failure' })

    const quiet = await startWithSubagent('quiet', 'Checking for alerts.')
    quiet.h.frame(taskNotif('tn-quiet', 'agent_quiet', 'toolu_quiet', 'Nothing found'))
    quiet.h.frame(assistantText('a-quiet-3', 'NO_REPLY'))
    quiet.h.frame(successResult('r-quiet-2'))
    quiet.h.notifyTurnEnd()
    const quietEnd = await quiet.ended
    expect(quietEnd).toEqual({ outcome: 'success', message: 'NO_REPLY' })
    const quietDelivery = makeDeliveryDeps()
    expect(await quietDelivery.deliver(quietEnd)).toEqual({
      status: 'completed',
      outputSnapshot: null
    })
    expect(quietDelivery.posted).toEqual([])

    const empty = await startWithSubagent('empty', 'Started background audit.')
    empty.h.frame(taskNotif('tn-empty', 'agent_empty', 'toolu_empty'))
    empty.h.frame(successResult('r-empty-2'))
    empty.h.notifyTurnEnd()
    expect(await empty.ended).toEqual({ outcome: 'success', message: 'Started background audit.' })

    const exited = await startWithSubagent('exit', 'Running diagnostics.')
    exited.h.setAgentExited()
    expect(await exited.ended).toEqual({ outcome: 'success', message: 'Running diagnostics.' })
  })

  it('ignores wake turns with a different origin and leaves look-around / memory tidy-up watches unchanged', async () => {
    // 1. A wake turn rooted at another turn (e.g. a person's turn in the same chat) is never returned.
    const foreign = createRunHarness()
    foreign.openUserTurn('person-msg-1', 'Check my private notes', 'u-person-1')
    foreign.launchSubagentTurn('person', 'Checking your notes.')

    const runSend = foreign.openUserTurn('run-foreign-1', 'Daily digest', 'u-run-1')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const foreignEnded = watchBotTurnEnds(foreign.host as never, {
      waitForBackgroundWork: true
    }).next(runSend)
    foreign.frame(assistantText('a-run-1', 'Daily digest: all clear.'))
    foreign.frame(successResult('r-run-1'))
    foreign.notifyTurnEnd()
    await vi.waitFor(() => expect(foreign.readsCount()).toBeGreaterThanOrEqual(1))

    foreign.frame(taskNotif('tn-person', 'agent_person', 'toolu_person', 'Notes read'))
    foreign.frame(assistantText('a-person-wake', 'Private answer for person.'))
    foreign.frame(successResult('r-person-wake'))
    foreign.notifyTurnEnd()
    expect(await foreignEnded).toEqual({ outcome: 'success', message: 'Daily digest: all clear.' })

    // 2. Default watchBotTurnEnds (as called by look-around and memory tidy-up) does not hold on live children.
    const bg = createRunHarness()
    const bgSend = bg.openRunPrompt('run-look-1', 'Look around')
    bg.launchSubagentTurn('look', 'Looked around.')
    expect(bg.liveChildren.size).toBe(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    expect(await watchBotTurnEnds(bg.host as never).next(bgSend)).toEqual({
      outcome: 'success',
      message: 'Looked around.'
    })
  })

  it('skips progress-only and subagent tool-op backgroundTasks batches without extra observations', async () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const send = h.openRunPrompt('run-prog-1', 'Audit modules')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)

    const progress = (tag: string, step: number) => ({
      type: 'system',
      subtype: 'task_progress',
      task_id: 'agent_prog_1',
      tool_use_id: 'toolu_prog_1',
      description: `Step ${tag}-${step}`,
      last_tool_name: 'Read',
      usage: { total_tokens: step * 1_000, tool_uses: step, duration_ms: step * 500 },
      uuid: `tp-${tag}-${step}`
    })
    const emitToolOp = (toolName: string, input: string, step: number) => {
      const current = h.liveChildren.get('agent_prog_1')!
      const at = NOW + 10_000 + step * 500
      h.liveChildren.set('agent_prog_1', {
        ...current,
        observedAt: at,
        operation: { toolName, input, basis: 'open', observedAt: at }
      })
      h.emitBackgroundBatch()
    }

    // Mid-Turn-1: launching a child and streaming progress + subagent tool-op batches must not wake.
    h.frame(
      bgToolUse('a-prog-1', 'toolu_prog_1', 'Agent', {
        prompt: 'audit modules',
        run_in_background: true
      })
    )
    h.frame(taskStarted('agent_prog_1', 'toolu_prog_1', 'local_agent'))
    await vi.advanceTimersByTimeAsync(500)
    const readsBeforeMid = h.readsCount()
    const batchesBeforeMid = h.bgBatchCount()

    for (let i = 1; i <= 5; i += 1) {
      h.frame(progress('mid', i))
      await vi.advanceTimersByTimeAsync(500)
    }
    for (let i = 1; i <= 3; i += 1) {
      emitToolOp('Grep', `pattern-${i}`, i)
      await vi.advanceTimersByTimeAsync(500)
    }
    await vi.advanceTimersByTimeAsync(2_500)
    expect(h.bgBatchCount() - batchesBeforeMid).toBe(8)
    expect(h.readsCount()).toBe(readsBeforeMid)

    // Turn 1 settles into waiting-background.
    h.frame(assistantText('a-prog-2', 'Audit running in the background.'))
    h.frame(successResult('r-prog-1'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(settled).toBe(false)
    const readsAfterTurn1 = h.readsCount()
    const batchesBeforeHold = h.bgBatchCount()

    // Post-Turn-1 hold: 10 progress ticks + 5 subagent tool ops spaced > flushMs must cause 0 wakes.
    for (let i = 1; i <= 10; i += 1) {
      h.frame(progress('hold', i + 5))
      await vi.advanceTimersByTimeAsync(500)
    }
    for (let i = 1; i <= 5; i += 1) {
      emitToolOp('Read', `src/example-${i}.ts`, i + 10)
      await vi.advanceTimersByTimeAsync(500)
    }
    await vi.advanceTimersByTimeAsync(2_500)
    expect(h.bgBatchCount() - batchesBeforeHold).toBe(15)
    expect(h.readsCount()).toBe(readsAfterTurn1)
    expect(settled).toBe(false)

    // Wake turn finishes and settles with Turn 2's final report.
    h.frame(taskNotif('tn-prog-1', 'agent_prog_1', 'toolu_prog_1', 'Audit complete'))
    h.frame(assistantText('a-prog-3', 'Final report after progress updates.'))
    h.frame(successResult('r-prog-2'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(await endedPromise).toEqual({
      outcome: 'success',
      message: 'Final report after progress updates.'
    })
  })

  it('wakes once and settles when the last blocking child clears without a wake turn', async () => {
    vi.useFakeTimers()
    const startHeld = async (id: string, turn1Text: string, monitorId?: string) => {
      const h = createRunHarness()
      const send = h.openRunPrompt(`run-clear-${id}`, `Run ${id}`)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
      const ended = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true }).next(send)
      await vi.advanceTimersByTimeAsync(0)
      if (monitorId) {
        h.liveChildren.set(monitorId, {
          id: monitorId,
          providerId: monitorId,
          kind: 'monitor',
          state: 'monitoring',
          membership: 'live',
          firstObservedAt: NOW,
          observedAt: NOW,
          stoppable: true,
          invocation: { invocationId: `toolu_${monitorId}`, generation: 1 }
        })
      }
      h.launchSubagentTurn(id, turn1Text)
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(500)
      return { h, ended }
    }

    // 1. Agent exit (backgroundTasks: null) wakes once and settles with Turn 1 prose.
    const exited = await startHeld('cexit', 'Running diagnostics before exit.')
    const readsBeforeExit = exited.h.readsCount()
    exited.h.setAgentExited()
    await vi.advanceTimersByTimeAsync(500)
    expect(await exited.ended).toEqual({
      outcome: 'success',
      message: 'Running diagnostics before exit.'
    })
    expect(exited.h.readsCount()).toBe(readsBeforeExit + 1)

    // 2. Child stop leaving only a monitor child wakes once and settles.
    const stopped = await startHeld('cstop', 'Started lint task.', 'mon-clear-1')
    const readsBeforeStop = stopped.h.readsCount()
    stopped.h.liveChildren.delete('agent_cstop')
    stopped.h.emitBackgroundBatch()
    await vi.advanceTimersByTimeAsync(500)
    expect(await stopped.ended).toEqual({ outcome: 'success', message: 'Started lint task.' })
    expect(stopped.h.readsCount()).toBe(readsBeforeStop + 1)

    // 3. After blocking children clear while a wake turn runs, monitor-only batches cause 0 wakes.
    const monitored = await startHeld('cmon', 'Started check.', 'mon-only-1')
    monitored.h.frame(taskNotif('tn-cmon', 'agent_cmon', 'toolu_cmon', 'Subagent done'))
    await vi.advanceTimersByTimeAsync(500)
    const readsAfterClear = monitored.h.readsCount()
    for (let i = 1; i <= 4; i += 1) {
      monitored.h.liveChildren.set('mon-only-1', {
        ...monitored.h.liveChildren.get('mon-only-1')!,
        observedAt: NOW + 20_000 + i * 500
      })
      monitored.h.emitBackgroundBatch()
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(monitored.h.readsCount()).toBe(readsAfterClear)
    monitored.h.frame(assistantText('a-cmon-3', 'Check finished cleanly.'))
    monitored.h.frame(successResult('r-cmon-2'))
    monitored.h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(500)
    expect(await monitored.ended).toEqual({
      outcome: 'success',
      message: 'Check finished cleanly.'
    })
  })
})
