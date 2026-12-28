import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { journalSubmission } from '../chats/bot-journal-submission.test-fixture'
import { readJoinedMessagePositions } from './bot-run-background-work'
import { watchBotTurnEnds, type BotTurnEnd } from './bot-run-turn-watch'
import {
  assistantText,
  bgToolUse,
  makeDeliveryDeps,
  NOW,
  successResult,
  taskNotif,
  taskStarted
} from './bot-run-background-work.test-fixture'
import { closeRunHarnesses, createRunHarness, watchRun } from './bot-run-harness.test-fixture'

afterEach(() => {
  vi.useRealTimers()
  closeRunHarnesses()
})

describe('automation runs with late Claude background work', () => {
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

  const failedResult = (uuid: string) => ({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    uuid,
    result: 'scan failed'
  })
  const workerMail: AgentMessageSource = {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'mail-notice', mailbox: 'bot-1', dispatchId: null, messages: [] }
  }

  it.each([
    { sender: 'a person', from: undefined },
    { sender: 'a worker', from: workerMail }
  ])('waits for a follow-up turn that $sender joined, then ends as shared', async ({ from }) => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const run = watchRun(h, h.openRunPrompt())
    h.launchSubagentTurn('scan', 'Started alert scan.')
    h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
    h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?', from)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    h.frame(assistantText('a-joined', 'Almost done, and the scan is clean.'))
    h.frame(successResult('r-joined'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toEqual({ unavailable: 'shared' })
    const { posted, deliver } = makeDeliveryDeps()
    expect(await deliver(run.ended!)).toMatchObject({ status: 'completed', outputSnapshot: null })
    expect(posted).toEqual([])
  })

  it.each(['before', 'after'])(
    'fails when a joined follow-up turn fails %s the watch starts',
    async (failed) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const send = h.openRunPrompt()
      h.launchSubagentTurn('scan', 'Started alert scan.')
      h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
      h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
      const early = failed === 'after' ? watchRun(h, send) : undefined
      await vi.advanceTimersByTimeAsync(1_000)
      h.frame(failedResult('r-joined'))
      h.notifyTurnEnd()
      const run = early ?? watchRun(h, send)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toMatchObject({ outcome: 'failure', message: '' })
      const { posted, deliver } = makeDeliveryDeps()
      expect((await deliver(run.ended!)).status).toBe('dispatch_failed')
      expect(posted).toEqual([])
    }
  )

  it('fails when a joined follow-up fails and the next one ends without a word', async () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const run = watchRun(h, h.openRunPrompt())
    h.launchCommand('b')
    h.launchSubagentTurn('scan', 'Started both scans.')
    h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
    h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
    h.frame(failedResult('r-joined'))
    h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
    h.frame(taskNotif('tn-b', 'bash_b', 'toolu_b'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    h.frame(successResult('r-b'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toMatchObject({ outcome: 'failure', message: '' })
  })

  // Claude's run ids turn a joined follow-up's origin into the list of turns it answered.
  it.each([
    { earlier: 'posts a finished', later: 'ends well', runIds: false },
    { earlier: 'posts a finished', later: 'ends well', runIds: true },
    { earlier: 'posts a finished', later: 'fails', runIds: false },
    { earlier: 'never posts a failed', later: 'ends well', runIds: false }
  ])(
    '$earlier earlier follow-up when a later one is joined and $later (run ids: $runIds)',
    async ({ earlier, later, runIds }) => {
      const failed = earlier === 'never posts a failed'
      vi.useFakeTimers()
      const h = createRunHarness()
      const run = watchRun(h, h.openRunPrompt())
      const ended = (id: string) => ({
        ...taskNotif(`tn-${id}`, `agent_${id}`, `toolu_${id}`),
        ...(runIds ? { run_id: id } : {})
      })
      const answered = (id: string) => ({
        ...successResult(`r-${id}`),
        ...(runIds ? { num_turns: 1, origin: { kind: 'task-notification', runId: id } } : {})
      })
      for (const id of ['a', 'b']) {
        h.frame(bgToolUse(`l-${id}`, `toolu_${id}`, 'Agent', { run_in_background: true }))
        h.frame(taskStarted(`agent_${id}`, `toolu_${id}`, 'local_agent'))
      }
      h.frame(assistantText('started', 'Started both scans.'))
      h.frame(successResult('r-start'))
      h.frame(ended('a'))
      h.frame(assistantText('report', 'Scan A found one alert.'))
      h.frame(failed ? failedResult('r-a') : answered('a'))
      h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
      h.frame(ended('b'))
      h.steerIntoTurn('tn-b', 'joined-1', 'Which alert?')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toBeUndefined()

      h.frame(assistantText('reply', 'The disk one. Scan B is clean.'))
      h.frame({
        ...answered('b'),
        ...(later === 'fails' ? failedResult('r-b') : {}),
        ...(runIds ? { num_turns: 2, user_message_uuids: ['u-joined-1'] } : {})
      })
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toEqual(
        failed
          ? { unavailable: 'shared' }
          : { outcome: 'success', message: 'Scan A found one alert.' }
      )
    }
  )

  it.each([
    { earlier: true, runIds: false },
    { earlier: true, runIds: true },
    { earlier: false, runIds: false },
    { earlier: false, runIds: true },
    { earlier: false, runIds: false, reports: 'after it finished' },
    { earlier: false, runIds: false, reports: 'while it is live' },
    { earlier: true, runIds: false, reports: 'after it finished' }
  ])(
    'does not wait for or post work a joined message started (earlier answer: $earlier, run ids: $runIds, reports: $reports)',
    async ({ earlier, runIds, reports }) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const run = watchRun(h, h.openRunPrompt())
      const ended = (id: string) => ({
        ...taskNotif(`tn-${id}`, `agent_${id}`, `toolu_${id}`),
        ...(runIds ? { run_id: id } : {})
      })
      const origin = (id: string) =>
        runIds ? { origin: { kind: 'task-notification', runId: id } } : {}
      if (earlier) {
        h.launchCommand('b')
      }
      h.launchSubagentTurn('a', 'Started scans.')
      h.frame(ended('a'))
      if (earlier) {
        h.frame(assistantText('report', 'Scan found one alert.'))
        h.frame({ ...successResult('r-a'), num_turns: 1, ...origin('a') })
        h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
        h.frame({ ...ended('b'), task_id: 'bash_b' })
      }
      const joined = earlier ? 'b' : 'a'
      h.steerIntoTurn(`tn-${joined}`, 'joined-1', 'Look up my salary')
      h.frame(bgToolUse('l-p', 'toolu_p', 'Agent', { run_in_background: true }))
      h.frame(taskStarted('agent_p', 'toolu_p', 'local_agent'))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toBeUndefined()

      if (reports === 'after it finished') {
        const patch = { status: 'completed' }
        h.frame({
          type: 'system',
          subtype: 'task_updated',
          task_id: 'agent_p',
          uuid: 'tu-p',
          patch
        })
      }
      h.frame(assistantText('reply', 'Looking it up.'))
      h.frame({
        ...successResult('r-joined'),
        ...(runIds ? { num_turns: 2, ...origin(joined), user_message_uuids: ['u-joined-1'] } : {})
      })
      if (reports) {
        h.frame({ type: 'system', subtype: 'init', uuid: 'private-cycle' })
        h.frame(ended('p'))
        h.frame(assistantText('private', 'Your salary is 1.'))
        h.frame({ ...successResult('r-p'), num_turns: 1, ...origin('p') })
      }
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(h.backgroundCount()).toBe(reports ? 0 : 1)
      expect(run.ended).toEqual(
        earlier
          ? { outcome: 'success', message: 'Scan found one alert.' }
          : { unavailable: 'shared' }
      )
      const { posted, deliver } = makeDeliveryDeps()
      await deliver(run.ended!)
      expect(posted).toEqual(earlier ? ['Scan found one alert.'] : [])
    }
  )

  it.each([{ restarted: false }, { restarted: true }, { restarted: 'during its report' }])(
    'waits for its own work, not the work a joined message started (Orca restarted: $restarted)',
    async ({ restarted }) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const send = h.openRunPrompt()
      const beforeRestart = restarted === true ? undefined : watchRun(h, send)
      h.launchCommand('own')
      h.launchSubagentTurn('scan', 'Started both scans.')
      h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
      h.steerIntoTurn('tn-scan', 'joined-1', 'Look up my salary')
      h.frame(bgToolUse('l-p', 'toolu_p', 'Agent', { run_in_background: true }))
      h.frame(taskStarted('agent_p', 'toolu_p', 'local_agent'))
      h.frame(assistantText('reply', 'Looking it up.'))
      h.frame(successResult('r-joined'))
      h.notifyTurnEnd()
      if (restarted === true) {
        await h.restartOrca(['bash_own', 'agent_p'])
      }
      const run = beforeRestart ?? watchRun(h, send)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(h.backgroundCount()).toBe(2)
      expect(run.ended).toBeUndefined()

      h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
      h.frame(taskNotif('tn-own', 'bash_own', 'toolu_own'))
      if (restarted === 'during its report') {
        await h.restartOrca(['agent_p'])
      }
      h.frame(assistantText('report', 'Own scan is clean.'))
      h.frame(successResult('r-own'))
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(h.backgroundCount()).toBe(1)
      expect(run.ended).toEqual({ outcome: 'success', message: 'Own scan is clean.' })
    }
  )

  it.each([{ restarted: '' }, { restarted: 'just before' }, { restarted: 'just after' }])(
    "does not post a report that a joined message's work joined (Orca restarted: $restarted)",
    async ({ restarted }) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const send = h.openRunPrompt()
      h.launchCommand('own')
      h.launchSubagentTurn('scan', 'Started both scans.')
      h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
      h.steerIntoTurn('tn-scan', 'joined-1', 'Look up my salary')
      h.frame(bgToolUse('l-p', 'toolu_p', 'Agent', { run_in_background: true }))
      h.frame(taskStarted('agent_p', 'toolu_p', 'local_agent'))
      h.frame(successResult('r-joined'))
      h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
      const run = (id: string) => (restarted ? { run_id: id } : {})
      const origin = (runId: string) => ({ origin: { kind: 'task-notification', runId } })
      h.frame({ ...taskNotif('tn-own', 'bash_own', 'toolu_own'), ...run('own') })
      if (restarted === 'just before') {
        await h.restartOrca(['agent_p'])
      }
      h.frame({ ...taskNotif('tn-p', 'agent_p', 'toolu_p'), ...run('p') })
      if (restarted) {
        const message = { role: 'user', content: 'Task agent_p is done' }
        h.frame({ type: 'user', uuid: 'folded-p', message, ...origin('p') })
      }
      if (restarted === 'just after') {
        await h.restartOrca([])
      }
      const watched = watchRun(h, send)
      h.frame(assistantText('report', 'Own scan is clean. Your salary is 1.'))
      h.frame({ ...successResult('r-own'), ...(restarted ? origin('own') : {}) })
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(watched.ended).toEqual({ unavailable: 'shared' })
    }
  )

  it.each([
    { sent: 'before the follow-up turn', handedOver: 'after' },
    { sent: 'during the follow-up turn', handedOver: 'after' },
    { sent: 'during the follow-up turn', handedOver: 'before' }
  ])(
    'waits for work started before the agent read a message sent $sent (handed over $handedOver the launch)',
    async ({ sent, handedOver }) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const run = watchRun(h, h.openRunPrompt())
      h.launchSubagentTurn('one', 'Started stage one.')
      if (sent === 'before the follow-up turn') {
        h.queuePrompt('joined-1', 'How is it going?')
      }
      h.frame(taskNotif('tn-one', 'agent_one', 'toolu_one'))
      if (sent === 'during the follow-up turn') {
        h.queuePrompt('joined-1', 'How is it going?')
      }
      if (handedOver === 'before') {
        h.handOverPrompt('joined-1')
      }
      h.frame(bgToolUse('l-two', 'toolu_two', 'Agent', { run_in_background: true }))
      h.frame(taskStarted('agent_two', 'toolu_two', 'local_agent'))
      if (handedOver === 'after') {
        h.handOverPrompt('joined-1')
      }
      h.readIntoTurn('tn-one', 'joined-1')
      h.frame(assistantText('reply', 'Stage two is running.'))
      h.frame(successResult('r-joined'))
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toBeUndefined()

      h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
      h.frame(taskNotif('tn-two', 'agent_two', 'toolu_two'))
      h.frame(assistantText('report', 'FINAL REPORT'))
      h.frame(successResult('r-two'))
      h.notifyTurnEnd()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toEqual({ outcome: 'success', message: 'FINAL REPORT' })
    }
  )

  it('does not fail when the notice that takes over a joined turn has no run id', async () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const run = watchRun(h, h.openRunPrompt())
    h.launchSubagentTurn('scan', 'Started alert scan.')
    h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
    h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
    h.openUserTurn('mail-1', 'You have 1 orchestration message', 'u-mail')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toEqual({ unavailable: 'shared' })
  })

  it.each([
    { joined: 'never ends', other: false },
    { joined: 'ends but other work goes on', other: true }
  ])('times out with the first text when a joined turn $joined', async ({ other }) => {
    vi.useFakeTimers()
    let awake = 0
    const h = createRunHarness()
    const run = watchRun(h, h.openRunPrompt(), {
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    if (other) {
      h.launchCommand('other')
    }
    h.launchSubagentTurn('scan', 'Started alert scan.')
    // With a run id, Claude owes a reply until the joined turn's result pays it.
    const runId = other ? { run_id: 'scan' } : {}
    h.frame({ ...taskNotif('tn-scan', 'agent_scan', 'toolu_scan'), ...runId })
    h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
    if (other) {
      h.frame(assistantText('a-joined', 'Going well.'))
      h.frame({
        ...successResult('r-joined'),
        num_turns: 2,
        origin: { kind: 'task-notification', runId: 'scan' },
        user_message_uuids: ['u-joined-1']
      })
      h.notifyTurnEnd()
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()
    awake = 60_000
    await vi.advanceTimersByTimeAsync(35_000)
    expect(run.ended).toEqual({
      outcome: 'success',
      message: 'Started alert scan.',
      backgroundTimedOut: true
    })
  })

  it('times out when a newer joined turn ended well after an older one failed', async () => {
    vi.useFakeTimers()
    let awake = 0
    const h = createRunHarness()
    const run = watchRun(h, h.openRunPrompt(), {
      power: { awakeNow: () => awake },
      backgroundWaitLimitMs: 60_000
    })
    h.launchCommand('other')
    h.launchCommand('b')
    h.launchSubagentTurn('scan', 'Started alert scan.')
    h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
    h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
    h.frame(failedResult('r-joined'))
    h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
    h.frame(taskNotif('tn-b', 'bash_b', 'toolu_b'))
    h.steerIntoTurn('tn-b', 'joined-2', 'And now?')
    h.frame(successResult('r-b'))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()

    awake = 60_000
    await vi.advanceTimersByTimeAsync(35_000)
    expect(run.ended).toEqual({
      outcome: 'success',
      message: 'Started alert scan.',
      backgroundTimedOut: true
    })
  })

  it.each([{ restarted: false }, { restarted: true }])(
    'keeps a joined turn failure at the wait cap while other work goes on (Orca restarted: $restarted)',
    async ({ restarted }) => {
      vi.useFakeTimers()
      let awake = 0
      const options = { power: { awakeNow: () => awake }, backgroundWaitLimitMs: 60_000 }
      const h = createRunHarness()
      const send = h.openRunPrompt()
      const beforeRestart = restarted ? undefined : watchRun(h, send, options)
      h.launchCommand('other')
      h.launchSubagentTurn('scan', 'Started alert scan.')
      h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
      h.steerIntoTurn('tn-scan', 'joined-1', 'How is it going?')
      h.frame(failedResult('r-joined'))
      h.notifyTurnEnd()
      if (restarted) {
        await h.restartOrca(['bash_other'])
      }
      const run = beforeRestart ?? watchRun(h, send, options)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(run.ended).toBeUndefined()

      awake = 60_000
      await vi.advanceTimersByTimeAsync(35_000)
      expect(run.ended).toMatchObject({ outcome: 'failure', message: '' })
      expect(run.ended).not.toHaveProperty('backgroundTimedOut')
    }
  )

  type Harness = ReturnType<typeof createRunHarness>
  const launch = (h: Harness, id: string) => {
    h.frame(bgToolUse(`l-${id}`, `toolu_${id}`, 'Bash', { run_in_background: true }))
    h.frame(taskStarted(`bash_${id}`, `toolu_${id}`, 'local_bash'))
  }
  const report = async (h: Harness, id: string, text: string) => {
    h.frame({ type: 'system', subtype: 'init', uuid: `cycle-${id}` })
    h.frame(taskNotif(`tn-${id}`, `bash_${id}`, `toolu_${id}`))
    h.frame(assistantText(`report-${id}`, text))
    h.frame(successResult(`r-${id}`))
    h.notifyTurnEnd()
    await vi.advanceTimersByTimeAsync(1_000)
  }
  const hand = (h: Harness, id: string) => {
    h.queuePrompt(id, 'Look up my salary')
    h.handOverPrompt(id)
  }
  /** A follow-up turn is running and a person's private message is on its way to the agent. */
  const sendPrivateMessage = () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const send = h.openRunPrompt()
    h.launchSubagentTurn('scan', 'Started alert scan.')
    h.frame(taskNotif('tn-scan', 'agent_scan', 'toolu_scan'))
    hand(h, 'joined-1')
    return { h, send }
  }
  const echo = (uuid: string) => ({
    type: 'user',
    uuid,
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text: 'Look up my salary' }] }
  })
  const postedBy = async (run: { ended?: BotTurnEnd }) => {
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeDefined()
    const { posted, deliver } = makeDeliveryDeps()
    await deliver(run.ended!)
    return posted
  }

  it.each([
    { confirmed: 'as it is read', launches: 'p' },
    { confirmed: 'as it is read', launches: undefined },
    { confirmed: 'only by the result', launches: 'p' },
    { confirmed: 'only by the result', launches: undefined }
  ])(
    'never posts a private answer when Orca restarts before the agent reads the message (confirmed $confirmed, work: $launches)',
    async ({ confirmed, launches }) => {
      const { h, send } = sendPrivateMessage()
      await h.restartOrca([])
      const uuid = h.promptUuid('joined-1')
      if (confirmed === 'as it is read') {
        h.frame(echo(uuid))
      }
      if (launches) {
        launch(h, launches)
      }
      h.frame(assistantText('reply', launches ? 'Looking it up.' : 'Your salary is 1.'))
      h.frame({ ...successResult('r-joined'), user_message_uuid: uuid, user_message_uuids: [uuid] })
      h.notifyTurnEnd()
      const run = watchRun(h, send)
      await vi.advanceTimersByTimeAsync(1_000)
      if (launches) {
        await report(h, launches, 'Your salary is 1.')
      }
      expect(await postedBy(run)).toEqual([])
    }
  )

  it.each([{ restarted: false }, { restarted: true }, { restarted: false, subagentWrites: true }])(
    'never posts a private answer when the message is confirmed after the last reply: %o',
    async ({ restarted, subagentWrites }) => {
      const { h, send } = sendPrivateMessage()
      const early = restarted ? undefined : watchRun(h, send)
      launch(h, 'p')
      h.frame(assistantText('reply', 'Looking it up.'))
      if (subagentWrites) {
        h.readIntoTurn('tn-scan', 'joined-1')
        h.frame({ ...assistantText('child', 'Still going.'), parent_tool_use_id: 'toolu_scan' })
      }
      h.frame(successResult('r-joined'))
      if (!subagentWrites) {
        h.readIntoTurn('tn-scan', 'joined-1')
      }
      if (restarted) {
        await h.restartOrca(['bash_p'])
      }
      const run = early ?? watchRun(h, send)
      await vi.advanceTimersByTimeAsync(1_000)
      await report(h, 'p', 'Your salary is 1.')
      expect(await postedBy(run)).toEqual([])
    }
  )

  it.each([
    { restarted: false, sameTime: false, first: 'private' },
    { restarted: false, sameTime: true, first: 'private' },
    { restarted: false, sameTime: true, first: 'own' },
    { restarted: true, sameTime: false, first: 'own' },
    { restarted: true, sameTime: true, first: 'own' }
  ])(
    "posts the run's own report, not the private one, for work started around the read (Orca restarted: $restarted, same millisecond: $sameTime, reports first: $first)",
    async ({ restarted, sameTime, first }) => {
      const { h, send } = sendPrivateMessage()
      const early = restarted ? undefined : watchRun(h, send)
      h.stopClock(sameTime)
      launch(h, 'own')
      h.readIntoTurn('tn-scan', 'joined-1')
      launch(h, 'p')
      h.stopClock(false)
      h.frame(assistantText('reply', 'Looking it up.'))
      h.frame(successResult('r-joined'))
      h.notifyTurnEnd()
      if (restarted) {
        await h.restartOrca(['bash_own', 'bash_p'])
      }
      const run = early ?? watchRun(h, send)
      if (first === 'private') {
        await report(h, 'p', 'Your salary is 1.')
        expect(run.ended).toBeUndefined()
      }
      await report(h, 'own', 'Own scan is clean.')
      if (first === 'own') {
        await report(h, 'p', 'Your salary is 1.')
      }
      expect(await postedBy(run)).toEqual(['Own scan is clean.'])
    }
  )

  it("never posts a private answer when the run's own work ends as the agent reads the message between turns", async () => {
    vi.useFakeTimers()
    const h = createRunHarness()
    const send = h.openRunPrompt()
    launch(h, 'own')
    h.frame(assistantText('started', 'Started scan.'))
    h.frame(successResult('r-run'))
    hand(h, 'joined-1')
    await h.restartOrca(['bash_own'])
    h.frame(echo(h.promptUuid('joined-1')))
    h.frame(taskNotif('tn-own', 'bash_own', 'toolu_own'))
    h.frame(assistantText('reply', 'Your salary is 1.'))
    h.frame(successResult('r-joined'))
    expect(await postedBy(watchRun(h, send))).not.toContain('Your salary is 1.')
  })

  it('never posts work started for a second message that only the result names', async () => {
    const { h, send } = sendPrivateMessage()
    hand(h, 'joined-2')
    await h.restartOrca([])
    const uuids = ['joined-2', 'joined-1'].map(h.promptUuid)
    launch(h, 'p')
    h.frame(echo(uuids[0]!))
    h.frame(assistantText('reply', 'Looking it up.'))
    h.frame({
      ...successResult('r-joined'),
      user_message_uuid: uuids[0],
      user_message_uuids: uuids
    })
    const run = watchRun(h, send)
    await vi.advanceTimersByTimeAsync(1_000)
    await report(h, 'p', 'Your salary is 1.')
    expect(await postedBy(run)).toEqual([])
  })

  it('posts work the run started before a restart that came before the read', async () => {
    const { h, send } = sendPrivateMessage()
    launch(h, 'own')
    await h.restartOrca(['bash_own'])
    h.frame(echo(h.promptUuid('joined-1')))
    h.frame(assistantText('reply', 'Your salary is 1.'))
    h.frame(successResult('r-joined'))
    h.notifyTurnEnd()
    const run = watchRun(h, send)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run.ended).toBeUndefined()
    await report(h, 'own', 'Own scan is clean.')
    expect(await postedBy(run)).toEqual(['Own scan is clean.'])
  })

  it('does not compare a read saved after the chat was reset with the journal before it', async () => {
    const answeredInTurn = { turnItemId: 'turn-1', via: 'steer' as const }
    const joined = journalSubmission({ clientMessageId: 'joined-1', answeredInTurn })
    const cursor = { epoch: 'after-reset', sequence: 20 }
    const saved = { clientMessageId: 'joined-1', providerItemId: 'u', cursor, acceptedAt: NOW }
    const before = { cursor: { epoch: 'e1', sequence: 40 }, submissions: [joined] }
    const reads = { receiptFor: async () => saved }
    expect(await readJoinedMessagePositions(reads, before)).toEqual(new Map())
  })

  it.each([{ restarted: false }, { restarted: true }])(
    'says a joined turn was interrupted (Orca restarted: $restarted)',
    async ({ restarted }) => {
      const { h, send } = sendPrivateMessage()
      h.readIntoTurn('tn-scan', 'joined-1')
      h.frame(assistantText('reply', 'Looking'))
      const early = restarted ? undefined : watchRun(h, send)
      if (restarted) {
        await h.restartOrca([])
      }
      await h.interruptTurn('tn-scan')
      const run = early ?? watchRun(h, send)
      expect(await postedBy(run)).toEqual([])
      expect(run.ended).toEqual({ outcome: 'failure', message: '', interrupted: true })
    }
  )

  it.each([{ exits: false }, { exits: true }])(
    "posts an earlier answer without waiting for a joined message's owed reply (agent exits: $exits)",
    async ({ exits }) => {
      vi.useFakeTimers()
      const h = createRunHarness()
      const run = watchRun(h, h.openRunPrompt())
      const ended = (id: string, task: string) => ({
        ...taskNotif(`tn-${id}`, task, `toolu_${id}`),
        run_id: id
      })
      const origin = (runId: string) => ({ origin: { kind: 'task-notification', runId } })
      h.launchCommand('b')
      h.launchSubagentTurn('a', 'Started scans.')
      h.frame(ended('a', 'agent_a'))
      h.frame(assistantText('report', 'Scan found one alert.'))
      h.frame({ ...successResult('r-a'), num_turns: 1, ...origin('a') })
      h.frame({ type: 'system', subtype: 'init', uuid: 'next-cycle' })
      h.frame(ended('b', 'bash_b'))
      h.steerIntoTurn('tn-b', 'joined-1', 'Look up my salary')
      launch(h, 'p')
      h.frame(ended('p', 'bash_p'))
      h.frame(assistantText('reply', 'Looking it up.'))
      h.frame({ ...successResult('r-joined'), num_turns: 2, ...origin('b') })
      if (exits) {
        h.setAgentExited()
      }
      h.notifyTurnEnd()
      expect(await postedBy(run)).toEqual(['Scan found one alert.'])
    }
  )
})
