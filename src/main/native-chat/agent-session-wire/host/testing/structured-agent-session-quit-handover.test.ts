import {
  HOST_TEST_THREAD,
  HOST_TEST_NOW,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { messageWords } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as HandoverModule from '../../delivery/structured-agent-session-handover'
import type * as ReadinessModule from '../../delivery/structured-agent-session-input-readiness'
import { STOP_WITHDRAWAL } from '../../../agent-session-journal/queued-messages/journal-unsent-send-hold'
import { readHostStructuredAgentSessionWork } from '../../observations/structured-agent-session-read-work'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const AS_CHECK = 'as its last check begins'
const ACCOUNT_CHANGED = 'during its last check, which finds another account'
const BEFORE_HANDOVER = 'between its last check and its handover'
const AFTER = 'after its handover has begun'
/** Resolves true when this moment has quit Orca. */
const reached = vi.hoisted((): { moment?: (name: string) => Promise<boolean> } => ({}))

vi.mock('../../delivery/structured-agent-session-input-readiness', async (importOriginal) => {
  const original = await importOriginal<typeof ReadinessModule>()
  return {
    ...original,
    assertStructuredAgentSessionInputReady: async (
      ...args: Parameters<typeof original.assertStructuredAgentSessionInputReady>
    ) => {
      const quit = await reached.moment?.(AS_CHECK)
      // The caller read `disposed` before this moment quit Orca.
      const disposed = args[0].disposed || quit === true
      if (await reached.moment?.(ACCOUNT_CHANGED)) {
        const { session, next } = args[0]
        session.restartSelection = { messageId: next.clientMessageId, current: () => false }
      }
      return original.assertStructuredAgentSessionInputReady({ ...args[0], disposed })
    }
  }
})
vi.mock('../../delivery/structured-agent-session-handover', async (importOriginal) => {
  const original = await importOriginal<typeof HandoverModule>()
  return {
    ...original,
    beginSubmissionHandover: async (
      ...args: Parameters<typeof original.beginSubmissionHandover>
    ) => {
      await reached.moment?.(BEFORE_HANDOVER)
      const begun = await original.beginSubmissionHandover(...args)
      return (
        begun && {
          ...begun,
          run: async (commit: Parameters<typeof begun.run>[0]) => {
            await reached.moment?.(AFTER)
            return begun.run(commit)
          }
        }
      )
    }
  }
})

let rig: QueuedMessageTestRig
const onMessageAdmitted = vi.fn()

afterEach(async () => {
  reached.moment = undefined
  await rig.dispose()
})

/** Send, quit Orca at the moment (after a Stop when asked), and start it again. */
async function sendAsOrcaQuits(
  moment: string,
  { stop = false, picked = false } = {}
): Promise<string> {
  rig = await createQueuedMessageTestRig({ restartable: true, hostDeps: { onMessageAdmitted } })
  await rig.settleAccepted(await rig.workingSend(), 'warmup')
  onMessageAdmitted.mockClear()
  const { acquireAborts } = rig.host.collaboratorsForTests().runtimeState
  let stopped: ReturnType<typeof rig.stop> | undefined
  let ended: Promise<void> | undefined
  reached.moment = async (name) => {
    if (name !== moment || ended) {
      return false
    }
    stopped = stop ? rig.stop() : undefined
    ended = rig.host.flushAllStreamedEvents()
    await eventually(() => expect(acquireAborts.quitting).toBe(true))
    return true
  }
  const { id, result } = rig.send(
    'sent as Orca quits',
    undefined,
    picked ? { targetSelection: { agent: 'codex' } } : {}
  )
  expect(await result).toMatchObject({ ok: true })
  await eventually(() => expect(ended).toBeDefined())
  await ended
  if (stop) {
    expect(await stopped).toMatchObject({ ok: true, value: { cancelled: true } })
  }
  reached.moment = undefined
  rig.crashRestartHostProcess()
  rig.dispatch.mockClear()
  return id
}

async function resumeUntilDispatched(): Promise<void> {
  expect(await rig.resume()).toMatchObject({ ok: true })
  await eventually(() => {
    const [session] = rig.host.collaboratorsForTests().sessions.values()
    if (session?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(rig.dispatch).toHaveBeenCalledTimes(1)
  })
}

// Race guard: a message caught by quit was saved as "Stopped manually", which nobody had done.
describe('a message on its way to the agent when Orca quits', () => {
  it.each([AS_CHECK, BEFORE_HANDOVER])(
    'waits for the person after the restart when quit comes %s',
    async (moment) => {
      const id = await sendAsOrcaQuits(moment)
      await eventually(async () => expect(await rig.queuePause()).toEqual({ reason: 'restarted' }))
      expect((await rig.submission(id))?.rejection?.kind).not.toBe('cancelled')
      expect(await rig.drafts()).toHaveLength(1)

      await resumeUntilDispatched()
      expect(await rig.drafts()).toHaveLength(0)
    }
  )

  it(`stays refused when quit comes ${ACCOUNT_CHANGED}`, async () => {
    const id = await sendAsOrcaQuits(ACCOUNT_CHANGED)
    expect(await rig.submission(id)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'accountSwitchInProgress' }
    })
    expect(await rig.drafts()).toHaveLength(0)
  })

  it('is announced once, when the next start hands it over', async () => {
    await sendAsOrcaQuits(BEFORE_HANDOVER, { picked: true })
    expect(onMessageAdmitted).not.toHaveBeenCalled()
    await resumeUntilDispatched()
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  })

  it(`stays stopped when the person stops it and quits ${AFTER}`, async () => {
    const id = await sendAsOrcaQuits(AFTER, { stop: true })
    expect(await rig.drafts()).toHaveLength(0)
    expect(await rig.submission(id)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'cancelled' }
    })
    await rig.resume()
    expect(await rig.queuePause()).toBeNull()
    expect(rig.dispatch).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'keeps an unwritten send refused between the delivery stop and the close (Stop first: %s)',
    async (stop) => {
      rig = await createQueuedMessageTestRig({ restartable: true })
      await rig.settleAccepted(await rig.workingSend(), 'warmup')
      const written = vi.fn()
      let stopped: ReturnType<typeof rig.stop> | undefined
      rig.dispatch.mockImplementationOnce(async ({ admitFreshInput }) => {
        stopped = stop ? rig.stop() : undefined
        rig.host.stopDelivery()
        await admitFreshInput?.(() => {
          written()
          return { kind: 'write', send: () => Promise.resolve() }
        })
        return { state: 'admitted' }
      })
      const { id, result } = rig.send('sent as Orca quits')
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await rig.submission(id))?.dispatchState).toBe('rejected')
      )
      await stopped
      await rig.quitRestartHostProcess()
      rig.dispatch.mockClear()

      expect(await rig.drafts()).toHaveLength(stop ? 0 : 1)
      expect((await rig.submission(id))?.rejection?.kind === 'cancelled').toBe(stop)
      await rig.resume()
      await eventually(async () => {
        expect(await rig.queuePause()).toBeNull()
        expect(rig.dispatch).toHaveBeenCalledTimes(stop ? 0 : 1)
      })
      expect(written).not.toHaveBeenCalled()
    }
  )

  it.each([false, true])(
    'keeps an unwritten send caught while its agent process is replaced (Stop first: %s)',
    async (stop) => {
      rig = await createQueuedMessageTestRig({ restartable: true })
      await rig.settleAccepted(await rig.workingSend(), 'warmup')
      rig.starts.mockClear()
      let releaseStart = (): void => {}
      rig.dispatch.mockImplementationOnce(async () => {
        releaseStart = rig.holdNextStart()
        throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
      })
      const { id, result } = rig.send('sent as Orca quits')
      expect(await result).toMatchObject({ ok: true })
      await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(1))
      if (stop) {
        rig.host.stopDelivery()
        expect(await rig.stop()).toMatchObject({ ok: true })
      }
      const ended = rig.quitRestartHostProcess()
      releaseStart()
      await ended
      rig.dispatch.mockClear()

      expect(await rig.drafts()).toHaveLength(stop ? 0 : 1)
      expect(await rig.submission(id)).toMatchObject({
        dispatchState: 'rejected',
        rejection: { kind: stop ? 'cancelled' : 'hostRestarted' }
      })
      await rig.resume()
      await eventually(async () => {
        expect(await rig.queuePause()).toBeNull()
        expect(rig.dispatch).toHaveBeenCalledTimes(stop ? 0 : 1)
      })
    }
  )
})

// Data loss and double-send guard: a send is handed over right before its write, not before its preparation.
describe('a message still being prepared for the agent', () => {
  it('keeps a twice interrupted send on its card when a new message finishes', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const cut = () => new Promise<never>(() => {})
    rig.dispatch.mockImplementationOnce(cut).mockImplementationOnce(cut)
    const id = await rig.workingSend()
    await rig.crashRestartHostFromDisk()
    expect(await rig.drafts()).toMatchObject([{ messageId: id }])
    await rig.sendNow(id)
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    await rig.crashRestartHostFromDisk()
    expect(await rig.drafts()).toEqual([{ messageId: id, state: 'waiting' }])
    await rig.settleAccepted(await rig.workingSend(), 'new')
    expect(await rig.drafts()).toEqual([{ messageId: id, state: 'waiting' }])
  })

  it.each(['a crash', 'its withdrawal'])(
    'is never written or taken as sent after %s',
    async (end) => {
      rig = await createQueuedMessageTestRig({ restartable: true })
      await rig.settleAccepted(await rig.workingSend(), 'warmup')
      const preparing = Promise.withResolvers<void>()
      const prepared = Promise.withResolvers<void>()
      const tried = Promise.withResolvers<void>()
      const written = vi.fn(async () => {})
      rig.dispatch.mockImplementationOnce(async ({ admitFreshInput }) => {
        await admitFreshInput?.(() => ({ kind: 'prepare' }))
        preparing.resolve()
        await prepared.promise
        await admitFreshInput?.(() => ({ kind: 'write', send: written })).finally(tried.resolve)
        return { state: 'admitted' }
      })
      const { id, result } = rig.send('almost sent')
      expect(await result).toMatchObject({ ok: true })
      await preparing.promise
      // A rewind, a fork or an agent switch asks this before it stops the agent.
      const { sessions } = rig.host.collaboratorsForTests()
      const [sessionId] = sessions.keys()
      const { state } = await readHostStructuredAgentSessionWork(
        { store: rig.host.deps.store, sessions },
        sessionId!,
        { kind: 'state' }
      )
      const crashed = end === 'a crash'
      await (crashed
        ? rig.crashRestartHostFromDisk()
        : rig.journal().resolveDispatch({
            clientMessageId: id,
            state: 'rejected',
            ...STOP_WITHDRAWAL,
            fence: 1
          }))
      prepared.resolve()
      await tried.promise
      expect(state.commandAdmission.handoverOwesSend).toBe(true)
      expect(await rig.drafts()).toHaveLength(crashed ? 1 : 0)
      expect(written).not.toHaveBeenCalled()
      expect((await rig.submission(id))?.dispatchState).toBe('rejected')
    }
  )
})

it('carries stopped words once when a refused steer opens a new turn', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const warm = await rig.workingSend()
  await rig.settleAccepted(warm, 'working')
  const journal = rig.journal()
  const append = (clientMessageId: string) =>
    journal.appendSubmission({
      clientMessageId,
      fence: 1,
      payloadFingerprint: clientMessageId,
      origin: 'client',
      source: { kind: 'user' },
      handoverRecorded: true,
      body: hostTestMessage(clientMessageId)
    })
  await append('stopped words')
  await journal.resolveDispatch({
    clientMessageId: 'stopped words',
    state: 'rejected',
    ...STOP_WITHDRAWAL,
    fence: 1
  })
  await journal.appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'working', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'working',
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(warm),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const delivered = Promise.withResolvers<string>()
  rig.dispatch.mockImplementationOnce(async ({ admitFreshInput }) => {
    await admitFreshInput!(
      () => ({ kind: 'write', send: () => Promise.resolve() }),
      undefined,
      'steer'
    )
    await admitFreshInput!((_, __, body) => ({
      kind: 'write',
      send: async () => delivered.resolve(messageWords(body!))
    }))
    return { state: 'admitted' }
  })
  await rig.send('followup').result
  expect(await delivered.promise).toContain('stopped words')
  await append('next')
  const next = await journal.prepareHandover({
    clientMessageId: 'next',
    fence: 1,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    body: hostTestMessage('next')
  })
  expect(next.carried).toBeNull()
})
