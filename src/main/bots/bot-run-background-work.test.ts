import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { ClaudeChildWorkDecoder } from '../claude/child-work/claude-child-work-decoder'
import { drainClaudeChildWork } from '../claude/child-work/claude-child-work-evidence'
import { restateKeptClaudeBackgroundTasks } from '../claude/relay/claude-kept-background-tasks'
import { keptClaudeSubagentLaunches } from '../claude/relay/claude-kept-turn'
import { claudeTurnLifecycleIdentity } from '../claude/structured/turns/claude-turn-lifecycle-item'
import { watchBotTurnEnds, type BotTurnEnd } from './bot-run-turn-watch'
import {
  assistantText,
  bgToolUse,
  CLAUDE_SESSION,
  makeDeliveryDeps,
  NOW,
  openRunJournal,
  runStatusFeed,
  successResult,
  taskNotif,
  taskStarted
} from './bot-run-background-work.test-fixture'
import { openRunTranslator } from './bot-run-claude-translator.test-fixture'

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
})

/** Drives real ClaudeChildWorkDecoder + real AgentHookServer + real StatusFeed signal + real SQLite journal + watchBotTurnEnds. */
function createRunHarness(provider: 'claude' | 'codex' | 'acp' = 'claude') {
  let clock = NOW
  const tick = () => clock++
  const sessionId = 'chat-example-1'
  const journal = openRunJournal(sessionId, provider, tick)
  const { dir, db, reads, cursor, admitPrompt, writeItem } = journal
  let childWork = new ClaudeChildWorkDecoder()
  const statusFeed = runStatusFeed({
    sessionId,
    provider,
    journal: {
      reads,
      cursor,
      appendItem: async (...row: Parameters<typeof writeItem>) => writeItem(...row)
    },
    now: () => clock,
    turnScope: () => translator.currentTurnScope()
  })
  let operationReads = 0
  let emitCompletion: (event: {
    type: string
    completion?: { sessionId: string }
  }) => void = () => {}
  let emitSub: (event: Record<string, unknown>) => void = () => {}

  let translator = openRunTranslator(journal, sessionId)

  cleanups.push(() => {
    translator.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const admitEvidence = (edges: AgentChildWorkEvidence[]) => {
    if (edges.length > 0) {
      statusFeed.publishChildWork(sessionId, edges)
    }
  }

  const drainChildWork = (at: number) => {
    admitEvidence(
      drainClaudeChildWork(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drain only asks prompts whether a card awaits an answer
        { childWork, translator, prompts: { awaitsAnswer: () => false } as never },
        null,
        at
      )
    )
  }

  /** Deliver one Claude SDK frame in host order: childWork.observe -> translator.handle -> drainChildWork. */
  const frame = (
    message: Record<string, unknown>,
    opts?: { startsTurn?: boolean; clientMessageId?: string }
  ) => {
    const at = tick()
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
    reads: {
      readBackgroundWork: (id: string) => statusFeed.backgroundWork.read(id),
      subscribeBackgroundWork: (
        fn: Parameters<typeof statusFeed.backgroundWork.subscribe>[0],
        id?: string
      ) => statusFeed.backgroundWork.subscribe(fn, id)
    },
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
    sessionId,
    get childWork() {
      return childWork
    },
    statusFeed,
    admitEvidence,
    emitUiBackgroundBatch: () =>
      emitSub({
        type: 'batch',
        batch: { items: [], submissions: [], removedItemIds: [] },
        backgroundTasks: {
          state: 'monitoring',
          children: statusFeed.readChildWork(sessionId) ?? []
        }
      }),
    frame,
    openRunPrompt: openUserTurn,
    openUserTurn,
    notifyTurnEnd,
    setClockBack: () => (clock -= 60_000),
    backgroundCount: () => statusFeed.backgroundWork.read(sessionId).count,
    readsCount: () => operationReads,
    launchSubagentTurn: (id: string, turn1Text: string) => {
      frame(bgToolUse(`a-${id}-1`, `toolu_${id}`, 'Agent', { prompt: id, run_in_background: true }))
      frame(taskStarted(`agent_${id}`, `toolu_${id}`, 'local_agent'))
      frame(assistantText(`a-${id}-2`, turn1Text))
      frame(successResult(`r-${id}-1`))
    },
    launchCommand: (id: string) => {
      frame(bgToolUse(`a-${id}-1`, `toolu_${id}`, 'Bash', { command: id, run_in_background: true }))
      frame(taskStarted(`bash_${id}`, `toolu_${id}`, 'local_bash'))
    },
    /** Orca restarts while the agent keeps running: only the journal survives. */
    restartOrca: async (openTaskIds: string[]) => {
      await statusFeed.drainChildWork(sessionId)
      statusFeed.forget(sessionId)
      translator.dispose()
      translator = openRunTranslator(journal, sessionId)
      childWork = new ClaudeChildWorkDecoder(translator.taskInvocations)
      restateKeptClaudeBackgroundTasks(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate here
        { childWork, translator, backgroundTasks: { restate: () => {} } as never },
        openTaskIds,
        false,
        keptClaudeSubagentLaunches((await reads.generation()).items)
      )
      drainChildWork(tick())
    },
    setAgentExited: () => {
      childWork.clear()
      drainChildWork(tick())
    },
    steerIntoTurn: (turnUuid: string, clientMessageId: string, text: string) => {
      admitPrompt(clientMessageId, text, `u-${clientMessageId}`, {
        turn: claudeTurnLifecycleIdentity(CLAUDE_SESSION, turnUuid),
        via: 'steer'
      })
      notifyTurnEnd()
    }
  }
}

/** Watches a run without awaiting it; `ended` stays undefined while the run waits. */
function watchRun(
  h: ReturnType<typeof createRunHarness>,
  send: Parameters<ReturnType<typeof watchBotTurnEnds>['next']>[0],
  options?: Parameters<typeof watchBotTurnEnds>[1]
) {
  const run: { ended?: BotTurnEnd } = {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
  const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true, ...options })
  void watch.next(send).then((ended) => (run.ended = ended))
  return run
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
    expect(h.backgroundCount()).toBe(0)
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
    expect(completion.status).toBe('dispatch_failed')
    expect(completion.outputSnapshot?.content).toBe('Initial check done; deep scan running.')
    expect(completion.error).toMatch(/Background work did not finish within 30 minutes/)
    expect(posted).toEqual([])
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
    expect(h.backgroundCount()).toBe(1)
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
    mon.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'mon-1',
      tool_use_id: 'toolu_mon',
      task_type: 'monitor',
      is_backgrounded: true,
      description: 'Watch CI',
      uuid: 'ts-mon-1'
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

  it.each([
    { name: 'as launched', restart: false },
    { name: 'after Orca restarts before the run', restart: true }
  ])('ignores background work that was live before its turn, $name', async ({ restart }) => {
    const h = createRunHarness()
    h.openUserTurn('person-msg-1', 'Start the long build', 'u-person-1')
    h.launchCommand('earlier')
    h.frame(successResult('r-person-1'))
    if (restart) {
      await h.restartOrca(['bash_earlier'])
    }

    const plainSend = h.openUserTurn('run-plain-1', 'Daily digest', 'u-run-1')
    h.frame(assistantText('a-run-1', 'Daily digest: all clear.'))
    h.frame(successResult('r-run-1'))
    expect(h.backgroundCount()).toBe(1)
    const plain = watchRun(h, plainSend)
    await vi.waitFor(() =>
      expect(plain.ended).toEqual({ outcome: 'success', message: 'Daily digest: all clear.' })
    )

    const ownSend = h.openUserTurn('run-own-1', 'Run checks', 'u-run-2')
    h.launchCommand('own')
    h.frame(assistantText('a-run-2', 'Checks running.'))
    h.frame(successResult('r-run-2'))
    const readsBefore = h.readsCount()
    const own = watchRun(h, ownSend)
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThan(readsBefore))
    expect(own.ended).toBeUndefined()

    h.frame(taskNotif('tn-own', 'bash_own', 'toolu_own', 'Checks passed'))
    h.frame(assistantText('a-run-3', 'All checks passed.'))
    h.frame(successResult('r-run-3'))
    h.notifyTurnEnd()
    expect(h.backgroundCount()).toBe(1)
    await vi.waitFor(() =>
      expect(own.ended).toEqual({ outcome: 'success', message: 'All checks passed.' })
    )
  })

  it('holds for its own command when Orca restarts before the journal has the start', async () => {
    const h = createRunHarness()
    await h.restartOrca(['bash_own'])

    // The kept agent's replay brings the run's turn and the start.
    const send = h.openRunPrompt('run-replayed-1', 'Run checks', 'u-run-1')
    h.launchCommand('own')
    h.frame(assistantText('a-run-1', 'Checks running.'))
    h.frame(successResult('r-run-1'))
    vi.useFakeTimers()
    const run = watchRun(h, send)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    h.frame(taskNotif('tn-own', 'bash_own', 'toolu_own', 'Checks passed'))
    h.frame(assistantText('a-run-2', 'All checks passed.'))
    h.frame(successResult('r-run-2'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toEqual({ outcome: 'success', message: 'All checks passed.' })
  })

  it('waits to the limit for earlier work when Orca restarts during the run', async () => {
    vi.useFakeTimers()
    let awake = 0
    const h = createRunHarness()
    h.openUserTurn('person-msg-1', 'Start the long build', 'u-person-1')
    h.launchCommand('earlier')
    const send = h.openRunPrompt('run-restart-1', 'Daily digest', 'u-run-1')
    h.frame(assistantText('a-run-1', 'Daily digest: all clear.'))
    h.frame(successResult('r-run-1'))
    await h.restartOrca(['bash_earlier'])
    const run = watchRun(h, send, {
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    awake = 60_000
    await vi.advanceTimersByTimeAsync(35_000)
    expect(run.ended).toEqual({
      outcome: 'success',
      message: 'Daily digest: all clear.',
      backgroundTimedOut: true
    })
  })

  it.each([
    { name: 'started again, after Orca restarts', finished: true, restart: true, calls: 0 },
    { name: 'started again, after 520 more calls', finished: true, restart: false, calls: 520 },
    { name: 'messaged while still working', finished: false, restart: false, calls: 0 },
    { name: 'left to a follow-up to start again', finished: true, later: true, calls: 0 }
  ])('holds for an earlier helper its turn $name', async ({ finished, restart, calls, later }) => {
    const h = createRunHarness()
    h.openUserTurn('person-msg-1', 'Ask a helper', 'u-person-1')
    h.launchSubagentTurn('helper', 'Asked.')
    if (finished) {
      h.frame(taskNotif('tn-helper-1', 'agent_helper', 'toolu_helper'))
      h.frame(successResult('r-helper-2'))
    }

    const send = h.openRunPrompt('run-helper-1', 'Ask the helper', 'u-run-1')
    if (later) {
      h.frame(assistantText('a-run-0', 'Helper is working.'))
      h.frame(successResult('r-run-0'))
    }
    h.frame(bgToolUse('a-run-1', 'toolu_message', 'SendMessage', { to: 'agent_helper' }))
    if (finished) {
      h.frame(taskStarted('agent_helper', 'toolu_message', 'local_agent'))
    }
    for (let i = 0; i < calls; i += 1) {
      h.frame(bgToolUse(`a-read-${i}`, `toolu_read_${i}`, 'Read', { file_path: 'example.txt' }))
    }
    h.frame(assistantText('a-run-2', 'Helper is working.'))
    h.frame(successResult('r-run-1'))
    if (restart) {
      await h.restartOrca(['agent_helper'])
    }
    vi.useFakeTimers()
    const run = watchRun(h, send)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    h.setAgentExited()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toEqual({ outcome: 'success', message: 'Helper is working.' })
  })

  it('reads again when its follow-up turn opens during a read', async () => {
    const h = createRunHarness()
    const send = h.openRunPrompt('run-race-1', 'Run checks', 'u-run-1')
    h.launchCommand('own')
    h.frame(assistantText('a-run-1', 'Checks running.'))
    h.frame(successResult('r-run-1'))
    let raced = false
    h.host.currentWork = async () => {
      if (!raced) {
        raced = true
        h.frame(taskNotif('tn-own', 'bash_own', 'toolu_own'))
      }
      return null
    }
    const run = watchRun(h, send)
    await vi.waitFor(() => expect(raced).toBe(true))
    h.frame(assistantText('a-run-2', 'All checks passed.'))
    h.frame(successResult('r-run-2'))
    h.notifyTurnEnd()
    await vi.waitFor(() =>
      expect(run.ended).toEqual({ outcome: 'success', message: 'All checks passed.' })
    )
  })

  it('ends in a busy chat, and past work a self-opened turn started before it', async () => {
    const h = createRunHarness()
    h.launchCommand('self')
    h.frame(successResult('r-self-1'))
    const send = h.openRunPrompt('run-busy-1', 'Daily digest', 'u-run-1')
    h.frame(assistantText('a-run-1', 'Daily digest: all clear.'))
    h.frame(successResult('r-run-1'))
    let reads = 0
    h.host.currentWork = async () => {
      if ((reads += 1) < 50) {
        h.notifyTurnEnd()
      }
      return null
    }
    const run = watchRun(h, send)
    await vi.waitFor(() =>
      expect(run.ended).toEqual({ outcome: 'success', message: 'Daily digest: all clear.' })
    )
    expect(h.backgroundCount()).toBe(1)
    expect(reads).toBe(1)
  })

  it.each([
    { name: 'started after the clock was set back', steps: ['back', 'call', 'start', 'end'] },
    { name: 'called earlier but first seen after', early: true, steps: ['start', 'end'] },
    { name: 'started by a follow-up turn', steps: ['end', 'call', 'start'] },
    { name: 'started by someone else during the run', steps: ['end', 'person', 'call', 'start'] }
  ])('holds for work $name', async ({ early, steps }) => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const step: Record<string, () => void> = {
      back: h.setClockBack,
      person: () => h.openUserTurn('person-msg-1', 'Check it', 'u-person-1'),
      call: () => h.frame(bgToolUse('a-call-1', 'toolu_check', 'Bash', { command: 'check' })),
      start: () => h.frame(taskStarted('bash_check', 'toolu_check', 'local_bash')),
      end: () => {
        h.frame(assistantText('a-run-1', 'Checks running.'))
        h.frame(successResult('r-run-1'))
      }
    }
    if (early) {
      step.person!()
      step.call!()
      h.frame(successResult('r-person-1'))
    }
    const send = h.openRunPrompt('run-hold-1', 'Run checks', 'u-run-1')
    steps.forEach((name) => step[name]!())
    h.frame(successResult('r-later-1'))
    const run = watchRun(h, send)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()
    h.setAgentExited()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toEqual({ outcome: 'success', message: 'Checks running.' })
  })

  it('settles when its own work clears without a wake turn while earlier work stays live', async () => {
    const h = createRunHarness()
    h.openUserTurn('person-msg-1', 'Start the long workflow', 'u-person-1')
    h.launchCommand('earlier')
    h.frame(successResult('r-person-1'))
    const send = h.openRunPrompt('run-clear-1', 'Run checks', 'u-run-1')
    h.launchCommand('own')
    h.frame(assistantText('a-run-1', 'Checks running.'))
    h.frame(successResult('r-run-1'))
    const run = watchRun(h, send)
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(1))
    expect(run.ended).toBeUndefined()

    h.admitEvidence([
      {
        type: 'removed',
        observedAt: NOW + 1_000,
        handle: { idKind: 'task_id', id: 'bash_own', runId: 'toolu_own' }
      }
    ])
    expect(h.backgroundCount()).toBe(1)
    await vi.waitFor(() =>
      expect(run.ended).toEqual({ outcome: 'success', message: 'Checks running.' })
    )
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
    expect(bg.backgroundCount()).toBe(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    expect(await watchBotTurnEnds(bg.host as never).next(bgSend)).toEqual({
      outcome: 'success',
      message: 'Looked around.'
    })
  })

  it('causes zero signal listener wakes and zero DB reads on progress ticks and UI batches', async () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const send = h.openRunPrompt('run-prog', 'Audit modules')
    const listenerWakes: { count: number; blocking: boolean }[] = []
    h.statusFeed.backgroundWork.subscribe(
      (_, { count, blocking }) => listenerWakes.push({ count, blocking }),
      h.sessionId
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
    let settled = false
    const endedPromise = watch.next(send).finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)

    h.launchSubagentTurn('prog', 'Audit running.')
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(0)
    expect(listenerWakes).toEqual([{ count: 1, blocking: true }])
    const readsAtHold = h.readsCount()

    for (let i = 1; i <= 30; i += 1) {
      h.frame({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'agent_prog',
        tool_use_id: 'toolu_prog',
        last_tool_name: 'Read',
        usage: { total_tokens: i * 1_000, tool_uses: i, duration_ms: i * 500 },
        uuid: `tp-${i}`
      })
      h.emitUiBackgroundBatch()
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(listenerWakes).toHaveLength(1)
    expect(h.readsCount()).toBe(readsAtHold)
    expect(settled).toBe(false)

    h.setAgentExited()
    expect(await endedPromise).toEqual({ outcome: 'success', message: 'Audit running.' })
    expect(listenerWakes).toEqual([
      { count: 1, blocking: true },
      { count: 0, blocking: false }
    ])
  })

  it('holds on background check --wait (incl. PowerShell), local_workflow, and kept-restart Bash; skips wrapped worker-start', async () => {
    const h = createRunHarness()
    const send = h.openRunPrompt('run-hold-types', 'Dispatch workers and workflow')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements the watch surface over real SQLite journal reads
    const watch = watchBotTurnEnds(h.host as never, { waitForBackgroundWork: true })
    let settled = false
    const done = watch.next(send).finally(() => (settled = true))

    h.frame({
      type: 'assistant',
      uuid: 'a-ht-1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_cw_ps',
            name: 'PowerShell',
            input: {
              command: 'timeout 60 orca orchestration check --wait',
              run_in_background: true
            }
          },
          {
            type: 'tool_use',
            id: 'toolu_ws_wrap',
            name: 'Bash',
            input: {
              command: 'timeout 30 orca orchestration worker-start --spec "a"',
              run_in_background: true
            }
          }
        ]
      }
    })
    h.frame(taskStarted('bash_cw_ps', 'toolu_cw_ps', 'local_bash'))
    h.frame(taskStarted('bash_ws_wrap', 'toolu_ws_wrap', 'local_bash'))
    h.frame({
      type: 'system',
      subtype: 'task_started',
      task_id: 'wf_1',
      task_type: 'local_workflow',
      is_backgrounded: true,
      uuid: 'ts-wf-1'
    })
    restateKeptClaudeBackgroundTasks(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restateKeptClaudeBackgroundTasks only calls backgroundTasks.restate in this test
      { childWork: h.childWork, backgroundTasks: { restate: () => {} } as never },
      ['bash_kept'],
      false
    )
    h.admitEvidence(h.childWork.drain(NOW + 10))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toMatchObject({
      count: 1,
      blocking: true
    })
    h.frame(assistantText('a-ht-2', 'Waiting on workers and workflow.'))
    h.frame(successResult('r-ht-1'))
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThanOrEqual(1))
    expect(settled).toBe(false)

    // Ending kept Bash leaves workflow + check --wait blocking (count=0, blocking=true).
    h.frame(taskNotif('tn-kept', 'bash_kept', 'toolu_kept'))
    h.frame(successResult('r-ht-kept'))
    h.notifyTurnEnd()
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toMatchObject({
      count: 0,
      blocking: true
    })
    expect(settled).toBe(false)

    // Ending workflow leaves only check --wait (+ non-blocking wrapped worker-start) holding.
    const readsBeforeWfEnd = h.readsCount()
    h.frame(taskNotif('tn-wf', 'wf_1', 'toolu_wf'))
    h.frame(successResult('r-ht-wf'))
    h.notifyTurnEnd()
    await vi.waitFor(() => expect(h.readsCount()).toBeGreaterThan(readsBeforeWfEnd))
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toMatchObject({
      count: 0,
      blocking: true
    })
    expect(settled).toBe(false)

    // Ending check --wait settles after its wake turn even while wrapped worker-start is still live.
    h.frame(taskNotif('tn-cw', 'bash_cw_ps', 'toolu_cw_ps'))
    h.frame(assistantText('a-ht-3', 'Workers done.'))
    h.frame(successResult('r-ht-2'))
    h.notifyTurnEnd()
    expect(h.statusFeed.backgroundWork.read(h.sessionId)).toMatchObject({
      count: 0,
      blocking: false
    })
    expect(await done).toEqual({ outcome: 'success', message: 'Workers done.' })
  })
})
