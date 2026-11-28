import { expect, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { admitStructuredAgentSessionInput } from '../../delivery/structured-agent-session-input-admission'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

type Dispatch = StructuredAgentSessionAdapter['dispatch']

/** A real host and journal whose children each get their own generation. */
export async function openingReleaseRig(
  options: Parameters<typeof createQueuedMessageTestRig>[0] = {}
) {
  let held: string | undefined
  let parkedBefore: number | undefined
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    distinctGenerations: true,
    ...options,
    hostDeps: {
      // The host's queued-message guard; it refuses only a card a case holds, once.
      assertQueuedMessageAllowed: (_sessionId, messageId) => {
        if (messageId === held) {
          held = undefined
          parkedBefore = parks.mock.calls.length
          throw new Error('held by this case')
        }
      },
      ...options.hostDeps
    }
  })
  const { deps, sessions, runtimeState } = rig.host.collaboratorsForTests()
  const parks = vi.spyOn(runtimeState.deliveryOrder, 'parkSends')
  const session = () => sessions.get(SESSION)!
  const journal = () => session().journal
  const released = () => vi.mocked(deps.adapter.releaseOpeningNotice!)

  /** The provider's turn for send `id`. */
  async function providerTurn(id: string, state: 'running' | 'completed') {
    await journal().appendItem(
      { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
      {
        kind: 'turn',
        turnId: `turn-of-${id}`,
        startedAt: HOST_TEST_NOW,
        userItemId: agentJournalSubmissionKey(id),
        ...(state === 'running' ? { state } : { state, completedAt: HOST_TEST_NOW })
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }

  /** Cards queued behind a running turn; `drain` ends that turn so the first card is handed over. */
  async function queuedBehindWork(...texts: string[]) {
    const working = await rig.workingSend()
    await rig.settleAccepted(working, 'working')
    await providerTurn(working, 'running')
    const cards: string[] = []
    for (const text of texts) {
      const result = await rig.send(text, 'queue-if-active').result
      if (!result.ok || !('queued' in result.value)) {
        throw new Error(`expected a queued card, got ${JSON.stringify(result)}`)
      }
      cards.push(result.value.queued.messageId)
    }
    return { cards, drain: () => providerTurn(working, 'completed') }
  }

  /** The next handover on the current child is refused for its permission mode, so the host
   *  retires that child and starts another for the same send. */
  function refuseAdmissionForPermission(): void {
    const refused = session().child!.generation
    // Armed by that handover only: the delivery loop's own outgrown-child check stays satisfied.
    let handingOver = false
    deps.adapter.permissionModeRequiresAcquisition = (id) =>
      handingOver && sessions.get(id)?.child?.generation === refused
    rig.dispatch.mockImplementationOnce(async (input) => {
      handingOver = true
      return admitThroughHost(input)
    })
  }

  /** An unnamed Stop whose acceptance save fails: it aborts the start and the handover, then is
   *  refused, so the child stays. Resolves with the Stop's answer once its abort fired. */
  async function stopWithFailedAcceptance() {
    vi.spyOn(journal(), 'acceptStop').mockRejectedValueOnce(new Error('disk full'))
    const aborted = vi.spyOn(runtimeState.acquireAborts, 'abort')
    const before = aborted.mock.calls.length
    const stopped = rig.stop()
    await eventually(() => expect(aborted.mock.calls.length).toBeGreaterThan(before))
    return stopped
  }

  /** Runs `during` at the replacement child's startup `ready` step, after it was marked started. */
  function atReplacementReady(during: () => void): void {
    const attempts = runtimeState.startupAttempts
    const ready = attempts.ready.bind(attempts)
    vi.spyOn(attempts, 'ready').mockImplementationOnce((...args) => {
      during()
      return ready(...args)
    })
  }

  type Written = Parameters<ReturnType<typeof journal>['resolveDispatch']>
  /** Wraps the first rejection write that `matches`: `before` runs ahead of it, `after` once it
   *  committed, both while the handover still waits on it. */
  function aroundRejection(hooks: {
    matches?: (input: Written[0]) => boolean
    before?: () => Promise<unknown>
    after?: () => Promise<unknown>
  }) {
    const write = journal().resolveDispatch.bind(journal())
    let seen: Written[0] | undefined
    const spy = vi.spyOn(journal(), 'resolveDispatch').mockImplementation(async (...args) => {
      if (seen || args[0].state !== 'rejected' || hooks.matches?.(args[0]) === false) {
        return write(...args)
      }
      seen = args[0]
      await hooks.before?.()
      const cursor = await write(...args)
      await hooks.after?.()
      return cursor
    })
    return { seen: () => seen, spy }
  }

  /** The id of the send in the rig provider's `index`th dispatch call. */
  const dispatched = (index: number) => rig.dispatch.mock.calls[index]?.[0].clientMessageId

  /** Automatic delivery's next claim of `card` is refused, so a Send Now can take it. */
  function holdNextAutomatic(card: string): void {
    held = card
  }

  return {
    rig,
    holdNextAutomatic,
    /** Delivery refused that claim and has since parked, so a later wake starts it afresh. */
    automaticParked: () => parkedBefore !== undefined && parks.mock.calls.length > parkedBefore,
    session,
    journal,
    released,
    providerTurn,
    queuedBehindWork,
    refuseAdmissionForPermission,
    stopWithFailedAcceptance,
    atReplacementReady,
    aroundRejection,
    dispatched
  }
}

export type OpeningReleaseRig = Awaited<ReturnType<typeof openingReleaseRig>>

/** A provider that hands the send to the host's real admission, which may refuse it. */
const admitThroughHost: Dispatch = async (input) => {
  await admitStructuredAgentSessionInput(input.admitFreshInput, () => {})
  return { state: 'admitted' }
}

/** A provider that sees its send aborted before any write; `before` runs first (e.g. a Stop). */
export function abortedBeforeWrite(before: () => Promise<unknown>): Dispatch {
  return async (input) => {
    await before()
    input.signal?.throwIfAborted()
    throw new Error('expected the send to be aborted')
  }
}

export const rejectedSend = (fact: Parameters<typeof agentSessionFailureWords>[0]) => ({
  state: 'rejected' as const,
  ...agentSessionFailureWords(fact, { surface: 'rejection' })
})
