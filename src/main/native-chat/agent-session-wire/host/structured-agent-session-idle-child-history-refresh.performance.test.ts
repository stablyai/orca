import type * as FsPromises from 'node:fs/promises'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { composeWorktreeId } from '#shared/worktree/id'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { encodeClaudeProjectPath } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { createClaudeAtRestHistoryReconciler } from '../../../claude/transcripts/claude-at-rest-history'
import {
  claudeTurn,
  claudeReply,
  claudePrompt,
  writeClaudeRows
} from '../../../claude/transcripts/claude-at-rest-history.test-fixture'
import type { DispatchWorkCheck } from './structured-agent-session-idle-child-history-refresh'
import { ReaderSlot } from '../../agent-session-journal/sql-reader/journal-sql-reader-slot'
import { claudeAndCodexAgents } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { refreshOpenStructuredAgentSessionAtRestHistory } from './structured-agent-session-at-rest-history-refresh'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  restTestSend,
  type RestTestRig
} from './testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  HOST_TEST_LOCATION,
  hostTestAttachParams
} from './testing/structured-agent-session-host-test-data.test-fixture'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../../runtime/orchestration/db/orchestration-db'

const io = vi.hoisted(() => ({ stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  const count =
    (k: keyof typeof io, fn: (...args: never[]) => unknown) =>
    (...args: never[]) => (io[k]++, fn(...args))
  return {
    ...fs,
    stat: count('stat', fs.stat),
    open: count('open', fs.open),
    readdir: count('readdir', fs.readdir),
    opendir: count('opendir', fs.opendir),
    readFile: count('readFile', fs.readFile)
  }
})

let active: RestTestRig | undefined
beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
)
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await active?.dispose()
  active = undefined
})

async function warmChat(hasOpenDispatch?: DispatchWorkCheck) {
  const history = createClaudeAtRestHistoryReconciler()
  const prove = vi.fn(history.proveAdvance)
  const awaitsSchedule = vi.fn(() => false)
  const agents = claudeAndCodexAgents({
    ...claudeAndCodexAgents().registration('claude')!.adapter,
    awaitsSchedule,
    proveExternalHistoryAdvance: prove,
    reconcileAtRestHistory: history.reconcile
  })
  const rig = await createRestTestRig({
    agents,
    hasOpenDispatch,
    idleSweep: { intervalMs: 60000, idleMs: () => null }
  })
  active = rig
  const cwd = join(rig.root, 'repo')
  const dir = join(rig.root, 'projects', encodeClaudeProjectPath(cwd))
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${THREAD}.jsonl`)
  const base = claudeTurn('0', null, 0, 'Initial', 'Initial reply')
  const write = (suffix: Record<string, unknown>[]) =>
    writeClaudeRows(
      path,
      [...base, ...suffix].map((row) => ({ ...row, sessionId: THREAD }))
    )
  await write([])
  rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
    launchAccount: {
      kind: 'fresh',
      route: 'unknown',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: rig.root }
    } as const,
    acquisitionGeneration: `gen-${fence}`,
    process: { hostId: 'local', pid: 4242, processStartTimeMs: 1700000000000, spawnToken },
    link: {
      linkId: `link-${fence}`,
      handle: claudeProviderHandle(THREAD, 'a0'),
      origin: rig.store.getRecord(SESSION)?.providerHandleChain.length ? 'resumed' : 'created',
      mintedAtFence: fence,
      observedAt: rig.clock.now
    }
  }))
  const attached = await rig.host.attach(
    REST_TEST_CALLER,
    hostTestAttachParams(null, {
      provider: 'claude',
      agent: 'claude',
      location: { ...HOST_TEST_LOCATION, workspaceId: composeWorktreeId('repo', cwd) },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: rig.root },
      providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
    })
  )
  expect(attached.ok).toBe(true)
  await rig.store.setSessionTabVisibility(SESSION, true)
  const send = async (text: string, count: number) => {
    expect(
      (
        await rig.host.send(
          REST_TEST_CALLER,
          restTestSend(text, rig.store.getConversation(SESSION)!.currentFence)
        )
      ).ok
    ).toBe(true)
    const { conversationDelivery, runtimeState } = rig.host.collaboratorsForTests()
    await conversationDelivery.loop.wake(SESSION)
    expect(rig.adapter.dispatch).toHaveBeenCalledTimes(count)
    expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false)
  }
  await send('Initial', 1)
  const ctx = rig.host.collaboratorsForTests()
  const session = ctx.sessions.get(SESSION)!
  const settle = (turnId: string) =>
    session.journal.appendItem(
      { provider: 'orca', clientMessageId: turnId },
      { kind: 'turn', turnId, state: 'completed', completedAt: rig.clock.now + 50000 },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await settle('u0')
  const refresh = () =>
    refreshOpenStructuredAgentSessionAtRestHistory(
      {
        ...ctx,
        isStarting: (id) => ctx.runtimeState.startFlights.has(id),
        retireIdleChild: ctx.lifetime.idleSweep.retireIdleChild
      },
      SESSION
    )
  return { rig, session, refresh, write, send, settle, prove, awaitsSchedule }
}

const outside = claudeTurn('1', 'd0', 10, 'Outside', 'Terminal reply')

const exitCommand = claudePrompt('exit', 'd1', 13, '<command-name>/exit</command-name>')
const exitOutput = claudePrompt(
  'stdout',
  'exit',
  14,
  '<local-command-stdout>Bye!</local-command-stdout>'
)

// #70589 guards one stat and zero journal reads, transcript opens or directory walks per unchanged warm focus.
it('keeps unchanged warm focus metadata-only despite unrelated journal writes and rejects incomplete or divergent tails', async () => {
  const { rig, session, refresh, write, settle } = await warmChat()
  const requests = vi.spyOn(ReaderSlot.prototype, 'request')
  await refresh()
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'noise' },
    { kind: 'status', text: 'updated' },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await rig.host.serialize(SESSION, async () => {})
  await session.activityRead
  await rig.host.collaboratorsForTests().clientDelivery.readStopping(SESSION)
  requests.mockClear()
  Object.assign(io, { stat: 0, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  for (let i = 0; i < 100; i++) {
    await refresh()
  }
  expect(io).toEqual({ stat: 100, open: 0, readdir: 0, opendir: 0, readFile: 0 })
  // A status read queued by the noise above may still land; one read per focus would be 100.
  expect(requests.mock.calls.length).toBeLessThan(10)
  await settle('u1')
  await write(outside)
  const prompts = vi.spyOn(session.journal.reads, 'claudeHistoryPrompts')
  const items = vi.spyOn(session.journal.reads, 'historyItems')
  await refresh()
  expect(prompts).not.toHaveBeenCalled()
  expect(items).not.toHaveBeenCalled()
  await settle('u0')
  for (const suffix of [
    [claudeReply('fix', 'd0', 5, 'Updated reply')],
    [claudePrompt('u1', 'd0', 10, 'Outside'), claudeReply('a1', 'u1', 11, 'Partial', null)],
    claudeTurn('x', 'missing', 5, 'Branch', 'Unrelated'),
    [...outside, exitCommand],
    [...outside, claudePrompt('exit', 'd1', 13, 'Unanswered'), exitOutput],
    [...outside, exitCommand, exitOutput, claudePrompt('after', 'stdout', 15, 'Unanswered')],
    [...outside, claudePrompt('u2', 'd1', 14, 'Next')],
    [...claudeTurn('x', 'd0', 5, 'Branch', 'Unrelated'), ...outside]
  ]) {
    await write(suffix)
    await refresh()
  }
  expect(rig.adapter.confirmIdle).not.toHaveBeenCalled()
  expect(session.child).not.toBeNull()
})

it('lets a send win during idle confirmation and abandons a changed source', async () => {
  const { rig, session, refresh, write, send, settle } = await warmChat()
  await write(outside)
  const confirmation = Promise.withResolvers<'idle'>()
  const confirming = Promise.withResolvers<void>()
  rig.adapter.confirmIdle.mockImplementationOnce(() => {
    confirming.resolve()
    return confirmation.promise
  })
  // The send's own check cannot prove the agent idle, so it goes to the running agent.
  rig.adapter.confirmIdle.mockResolvedValueOnce('unknown')
  const flight = refresh()
  await confirming.promise
  await send('concurrent', 2)
  confirmation.resolve('idle')
  await flight
  await settle('u-other')
  rig.adapter.confirmIdle.mockImplementationOnce(async () => {
    await write([])
    return 'idle' as const
  })
  await refresh()
  expect(rig.adapter.confirmIdle).toHaveBeenCalledTimes(3)
  expect(session.child).not.toBeNull()
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
})

it('keeps the same attachment when a terminal rewind removes the exchange during provider drain', async () => {
  const { rig, session, refresh, write } = await warmChat()
  const child = session.child
  const runtime = rig.host.collaboratorsForTests().runtimeState
  const flush = runtime.flushEventSink.bind(runtime)
  await write(outside)
  vi.spyOn(runtime, 'flushEventSink').mockImplementationOnce(async (...args) => {
    await write([])
    return flush(...args)
  })
  await refresh()
  expect(session.child).toBe(child)
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
  await write(outside)
  await refresh()
  expect(session.child).toBeNull()
})

const hostSend = (rig: RestTestRig, text: string) =>
  rig.host.send(REST_TEST_CALLER, restTestSend(text))
const sentTexts = (rig: RestTestRig) =>
  rig.adapter.dispatch.mock.calls.map(([{ body }]) => body.blocks[0])

// #100002: a message sent to an idle warm agent forked the conversation before the outside turn.
it('imports an outside turn before admitting quick sends, in arrival order', async () => {
  const { rig, session, write } = await warmChat()
  const child = session.child
  await write(outside)
  const first = hostSend(rig, 'first')
  const second = hostSend(rig, 'second')
  expect((await Promise.all([first, second])).map(({ ok }) => ok)).toEqual([true, true])
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
  expect(rig.adapter.closeSession).toHaveBeenCalledTimes(1)
  expect(rig.adapter.acquire).toHaveBeenCalledTimes(2)
  expect(session.child).not.toBe(child)
  const { entries } = await rig.host.reads.agentReadPage(SESSION, 20)
  expect(entries).toMatchObject(
    ['Initial', 'Outside', 'Terminal reply', 'first', 'second'].map((text) => ({ text }))
  )
  expect(sentTexts(rig)).toEqual(
    ['Initial', 'first', 'second'].map((text) => expect.objectContaining({ text }))
  )
})

it('sends once on the same agent when the refresh fails, and never checks a busy chat', async () => {
  const { rig, session, write, send, prove } = await warmChat()
  const child = session.child
  await write(outside)
  prove.mockRejectedValueOnce(new Error('unreadable'))
  await send('after failure', 2)
  expect(prove).toHaveBeenCalledTimes(1)
  await session.journal.appendItem(
    { provider: 'orca', clientMessageId: 'running' },
    { kind: 'turn', turnId: 'running', state: 'running' },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  expect((await hostSend(rig, 'busy')).ok).toBe(true)
  expect(prove).toHaveBeenCalledTimes(1)
  expect(session.child).toBe(child)
})

it('keeps an agent whose own wakeup is due when a message is sent', async () => {
  const { rig, session, write, send, awaitsSchedule } = await warmChat()
  const child = session.child
  await write(outside)
  awaitsSchedule.mockReturnValue(true)
  await send('while a wakeup is due', 2)
  expect(session.child).toBe(child)
  expect(rig.adapter.closeSession).not.toHaveBeenCalled()
})

it('answers a repeated operation id without checking outside history again', async () => {
  const { rig, write, prove } = await warmChat()
  const message = restTestSend('once')
  expect((await rig.host.send(REST_TEST_CALLER, message)).ok).toBe(true)
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
  await write(outside)
  prove.mockClear()
  expect(await rig.host.send(REST_TEST_CALLER, message)).toMatchObject({ ok: true, replayed: true })
  expect(prove).not.toHaveBeenCalled()
  expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2)
})

/** Holds the old agent's stop open, so a test can act while a send waits for it. */
function holdStop(rig: RestTestRig) {
  const started = Promise.withResolvers<void>()
  const exited = Promise.withResolvers<boolean>()
  rig.adapter.closeSession.mockImplementationOnce(() => {
    started.resolve()
    return exited.promise
  })
  return { started: started.promise, release: () => exited.resolve(true) }
}

const expectClosedWithoutNewAgent = async (rig: RestTestRig) => {
  const { sessions, conversationDelivery } = rig.host.collaboratorsForTests()
  await conversationDelivery.loop.wake(SESSION)
  expect(sessions.get(SESSION)?.child ?? null).toBeNull()
  expect(rig.adapter.acquire).toHaveBeenCalledTimes(1)
  expect(rig.adapter.dispatch).toHaveBeenCalledTimes(1)
}

it('lets a close right behind a send end the chat', async () => {
  const { rig } = await warmChat()
  const sent = hostSend(rig, 'then closed')
  await rig.host.close(SESSION, 'user-close')
  expect((await sent).ok).toBe(true)
  await expectClosedWithoutNewAgent(rig)
})

it.each([
  ['close', (rig: RestTestRig) => rig.host.close(SESSION, 'user-close')],
  [
    'workspace sleep',
    (rig: RestTestRig) =>
      rig.host.sleepWorkspace(rig.store.getRecord(SESSION)!.location.workspaceId)
  ]
])('keeps a %s behind the send that is retiring the old agent', async (_name, end) => {
  const { rig, write } = await warmChat()
  await write(outside)
  const stop = holdStop(rig)
  const sent = hostSend(rig, 'then ended')
  await stop.started
  const ended = end(rig)
  stop.release()
  expect((await sent).ok).toBe(true)
  await ended
  await expectClosedWithoutNewAgent(rig)
})

it('accepts a send whose old agent is still stopping when the app quits', async () => {
  const { rig, write } = await warmChat()
  await write(outside)
  const stop = holdStop(rig)
  const sent = hostSend(rig, 'then quit')
  await stop.started
  const flushed = rig.host.flushAllStreamedEvents()
  stop.release()
  expect((await sent).ok).toBe(true)
  await flushed
})

it('abandons a slow check at the deadline but never a started stop', async () => {
  const { rig, session, write, settle } = await warmChat()
  const child = session.child
  await write(outside)
  const deadlines = [new AbortController(), new AbortController()]
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadlines[0].signal)
  rig.adapter.confirmIdle.mockImplementationOnce(() => {
    deadlines[0].abort()
    return new Promise(() => {})
  })
  expect((await hostSend(rig, 'slow check')).ok).toBe(true)
  await rig.host.collaboratorsForTests().conversationDelivery.loop.wake(SESSION)
  expect(session.child).toBe(child)
  await settle('u0')

  const stop = holdStop(rig)
  const childAtAdmission: unknown[] = []
  const writeNow = session.journal.write.bind(session.journal)
  vi.spyOn(session.journal, 'write').mockImplementation((command, facts) => {
    if (command.kind === 'send-admission') {
      childAtAdmission.push(session.child)
    }
    return writeNow(command, facts)
  })
  vi.spyOn(rig.host.deps.logger, 'warn').mockImplementationOnce(stop.release)
  timeout.mockReturnValueOnce(deadlines[1].signal)
  const sent = hostSend(rig, 'slow stop')
  await stop.started
  deadlines[1].abort()
  expect((await sent).ok).toBe(true)
  expect(childAtAdmission).toEqual([null])
})
