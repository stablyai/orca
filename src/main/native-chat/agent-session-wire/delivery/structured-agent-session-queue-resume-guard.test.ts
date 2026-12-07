import { expect, it } from 'vitest'
import { structuredQueueResumeHeldByUsageLimit } from './structured-agent-session-queue-resume-guard'
import { usageLimitResumeDecision } from '../recovery/structured-agent-session-usage-limit-in-force'
import type { HostUsageLimitCut } from '../recovery/structured-agent-session-usage-limit-chain'

const NOW = 1_800_000_000_000
const cut = (resetsAt?: number): HostUsageLimitCut => ({
  turnItemId: 'limited-turn',
  chain: 0,
  turnEndedAt: NOW - 1_000,
  ...(resetsAt === undefined ? {} : { resetsAt })
})
const limitPause = { reason: 'failed' as const, since: { epoch: 'e', sequence: 10 } }

/** The journal reads the guard makes, in order: each cut read takes the next of `cuts`. */
function journal(cuts: (HostUsageLimitCut | null)[], pending: { acceptedSequence: number }[] = []) {
  let read = 0
  const fake = {
    reads: {
      usageLimitCut: async () => cuts[Math.min(read++, cuts.length - 1)] ?? null,
      pendingSubmissions: async () =>
        pending.map((p) => ({ dispatchState: 'pending' as const, ...p }))
    },
    queuedMessages: { pauses: async () => [limitPause] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads only these journal members.
  return fake as unknown as Parameters<typeof structuredQueueResumeHeldByUsageLimit>[0]
}
const limit = (held: boolean, stillValid = true) => ({
  decide: async () =>
    held ? { held: true as const } : { held: false as const, stillValid: () => stillValid }
})
const heldBy = async (...args: Parameters<typeof structuredQueueResumeHeldByUsageLimit>) =>
  (await structuredQueueResumeHeldByUsageLimit(...args)).held

it('leaves the pause to a send on its way even while that send hides the cut', async () => {
  expect(await heldBy(journal([null, null], [{ acceptedSequence: 11 }]), 's', limit(false))).toBe(
    true
  )
  // A send from before the pause began lifts nothing, so it does not hold Resume.
  expect(await heldBy(journal([null, null], [{ acceptedSequence: 9 }]), 's', limit(false))).toBe(
    false
  )
})

it('holds when the limit is in force or the cut moved during the reads', async () => {
  const stays = cut(NOW - 1)
  expect(await heldBy(journal([stays, cut(NOW + 1)]), 's', limit(false))).toBe(true)
  expect(await heldBy(journal([stays, stays]), 's', limit(true))).toBe(true)
  const free = await structuredQueueResumeHeldByUsageLimit(
    journal([stays, stays]),
    's',
    limit(false, false)
  )
  // The account check is the caller's, at the write boundary.
  expect(free.held === false && free.stillValid()).toBe(false)
})

type Verdict = { unknownReset?: boolean; awaitingRoom?: boolean; resetsAt?: number }

function holds(settledAfterAttribute: boolean, verdict: Verdict = {}) {
  let attributed = false
  let binding = { witness: 'account', launchFence: 1, runtimeFence: 1 }
  return {
    bindingHolds: (_id: string, _host: unknown, current: unknown) =>
      attributed && settledAfterAttribute && current === binding,
    attributionBinding: () => binding,
    attribute: async () => {
      attributed = true
    },
    /** As a later sweep does: a new, equally valid binding. */
    republish: () => {
      binding = { ...binding }
    },
    withSwitchReset: <T>(_id: string, read: T) => read,
    verdict: (_id: string, limited: { resetsAt: number }) => ({
      resetsAt: verdict.resetsAt ?? limited.resetsAt,
      unknownReset: verdict.unknownReset ?? false,
      awaitingReading: false,
      awaitingRoom: verdict.awaitingRoom ?? false,
      releasedByRoom: false
    })
  }
}

it('holds on unsettled attribution, but never on a genuinely unknown reset', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake holds ignore the host.
  const host = {} as Parameters<typeof usageLimitResumeDecision>[1]
  const now = () => NOW
  const decide = async (h: ReturnType<typeof holds>, read: HostUsageLimitCut) =>
    (await usageLimitResumeDecision(h, host, 's', read, now)).held
  expect(await decide(holds(false), cut())).toBe(true)
  expect(await decide(holds(true), cut())).toBe(false)
  expect(await decide(holds(true), cut(NOW + 1))).toBe(true)
  // The boundary is the reset itself, as Continue's.
  expect(await decide(holds(true), cut(NOW))).toBe(false)
})

it('holds on a known reset ahead despite an unknown account reading, and until a moved account has room', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake holds ignore the host.
  const host = {} as Parameters<typeof usageLimitResumeDecision>[1]
  const decide = async (verdict: Verdict, read: HostUsageLimitCut) =>
    (await usageLimitResumeDecision(holds(true, verdict), host, 's', read, () => NOW)).held
  expect(await decide({ unknownReset: true }, cut(NOW + 60_000))).toBe(true)
  expect(await decide({ unknownReset: true }, cut(NOW - 1))).toBe(false)
  expect(await decide({ awaitingRoom: true, resetsAt: NOW - 1 }, cut(NOW - 1))).toBe(true)
})

it("checks the decision's own account binding at the write boundary, not a later valid one", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake holds ignore the host.
  const host = {} as Parameters<typeof usageLimitResumeDecision>[1]
  const h = holds(true)
  const decision = await usageLimitResumeDecision(h, host, 's', cut(NOW - 1), () => NOW)
  if (decision.held) {
    throw new Error('expected a free decision')
  }
  expect(decision.stillValid()).toBe(true)
  h.republish()
  expect(decision.stillValid()).toBe(false)
})
