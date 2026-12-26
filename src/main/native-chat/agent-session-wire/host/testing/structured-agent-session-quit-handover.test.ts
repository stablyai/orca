import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as HandoverModule from '../../delivery/structured-agent-session-handover'
import type * as ReadinessModule from '../../delivery/structured-agent-session-input-readiness'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const AS_CHECK = 'as its last check begins'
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
})
