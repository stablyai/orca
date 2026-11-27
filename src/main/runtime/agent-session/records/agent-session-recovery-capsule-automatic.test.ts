import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  marker,
  NOW,
  SESSION
} from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { AgentSessionRecoveryCapsule } from './agent-session-recovery-capsule'
import {
  AUTOMATIC_CONTINUATION_WINDOW_MS,
  readAutomaticReservationLedger,
  writeAutomaticRestartLedger
} from './agent-session-recovery-automatic-ledger'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'

// A crash loop: each launch reserves the cut chats automatically, and a run can die before it
// settles anything. A cut whose continuation was never accepted is taken again by the next launch.

let directory: string
let capsule: AgentSessionRecoveryCapsule

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-recovery-automatic-'))
  capsule = new AgentSessionRecoveryCapsule(directory)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const MINUTE = 60_000
/** Every reservation in these tests belongs to a gone run. */
const GONE = { ours: () => false, before: Number.POSITIVE_INFINITY }
const reserved = (markers: readonly { sessionId: string }[]) => markers.map((m) => m.sessionId)

/** One launch: reclaim what a gone run reserved, take what the ledger allows and, unless the run
 *  dies first, send each (a take is counted at its send). */
async function launch(startedAt: number, operationId: string, sends = true) {
  await capsule.reclaimResumes(startedAt, GONE)
  const taken = await capsule.beginResume(undefined, operationId, startedAt, true)
  if (sends) {
    for (const offer of taken) {
      await capsule.recordAutomaticTake(offer, startedAt)
    }
  }
  return reserved(taken)
}

async function send(markers: readonly AgentSessionResumeMarker[], at: number) {
  for (const offer of markers) {
    await capsule.recordAutomaticTake(offer, at)
  }
}

describe('automatic restart continuation across a crash loop', () => {
  it('retries a chat whose continuation never reached the agent at the next launch', async () => {
    await capsule.record([marker()], NOW)
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION])
    // Launch A died before settling; launch B starts 2 minutes later, inside the 10-minute lease.
    expect(await launch(NOW + 2 * MINUTE, 'launch-b')).toEqual([SESSION])
  })

  it('does not take a chat again once its continuation was accepted', async () => {
    await capsule.record([marker(), marker({ sessionId: 'second' })], NOW)
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION, 'second'])
    // Only the first chat's continuation was accepted before the run died.
    await capsule.completeResume('launch-a', [SESSION], NOW + MINUTE)
    expect(await launch(NOW + 2 * MINUTE, 'launch-b')).toEqual(['second'])
  })

  it('retries a filed failure, such as a start that never finished', async () => {
    await capsule.record([marker()], NOW)
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION])
    await capsule.failResume(
      'launch-a',
      [
        {
          sessionId: SESSION,
          failedAt: NOW,
          outcome: 'refused',
          reason: 'agent_session_owner_restart_failed',
          latestPrompt: '',
          latestUserItemId: null
        }
      ],
      NOW
    )
    expect(await capsule.list(NOW)).toEqual([])
    expect(await launch(NOW + 6 * MINUTE, 'launch-b')).toEqual([SESSION])
    // The failure's guidance stays until the retry settles.
    expect(await capsule.listFailed(NOW + 6 * MINUTE)).toHaveLength(1)
  })

  it('leaves filed failures to a person on an unnamed manual action, as before', async () => {
    await capsule.record([marker()], NOW)
    await capsule.beginResume([SESSION], 'manual', NOW)
    await capsule.failResume(
      'manual',
      [
        {
          sessionId: SESSION,
          failedAt: NOW,
          outcome: 'refused',
          reason: 'agent_session_owner_restart_failed',
          latestPrompt: '',
          latestUserItemId: null
        }
      ],
      NOW
    )
    expect(reserved(await capsule.beginResume(undefined, 'manual-all', NOW))).toEqual([])
  })

  it('takes a cut twice at most: the launch that finds it and the next', async () => {
    await capsule.record([marker()], NOW)
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION])
    expect(await launch(NOW + 6 * MINUTE, 'launch-b')).toEqual([SESSION])
    // The run after that leaves it to a person.
    expect(await launch(NOW + 12 * MINUTE, 'launch-c')).toEqual([])
  })

  it('takes a chat at most three times in five minutes across its cuts', async () => {
    for (const offset of [0, 1, 2]) {
      // Each launch cut the chat again: a new cut each time.
      await capsule.reclaimResumes(NOW + offset * MINUTE, GONE)
      await capsule.record(
        [
          marker({
            work: { kind: 'turn', id: `turn-${offset}` },
            recordedAt: NOW + offset * MINUTE
          })
        ],
        NOW + offset * MINUTE
      )
      expect(await launch(NOW + offset * MINUTE, `launch-${offset}`)).toEqual([SESSION])
    }
    await capsule.record(
      [marker({ work: { kind: 'turn', id: 'turn-3' }, recordedAt: NOW + 3 * MINUTE })],
      NOW + 3 * MINUTE
    )
    expect(await launch(NOW + 3 * MINUTE, 'too-soon')).toEqual([])
    expect(await launch(NOW + 6 * MINUTE, 'later')).toEqual([SESSION])
  })

  it('retries next launch a cut a launch took and filed, though it predates that launch', async () => {
    // A quit at T records the cut; the launch at T+1 takes it (it is the last run's) and files a
    // failure with the original offer.
    await capsule.record([marker()], NOW)
    const first = NOW + MINUTE
    await capsule.reclaimResumes(first, GONE)
    const takenA = await capsule.beginResume(undefined, 'launch-a', first, { recordedSince: NOW })
    expect(reserved(takenA)).toEqual([SESSION])
    await send(takenA, first)
    await capsule.failResume(
      'launch-a',
      [
        {
          sessionId: SESSION,
          failedAt: first,
          outcome: 'refused',
          reason: 'agent_session_owner_restart_failed',
          latestPrompt: '',
          latestUserItemId: null
        }
      ],
      first
    )
    // The next launch's previous run started at T+1, after the cut was recorded.
    const second = NOW + 7 * MINUTE
    await capsule.reclaimResumes(second, GONE)
    expect(
      reserved(await capsule.beginResume(undefined, 'launch-b', second, { recordedSince: first }))
    ).toEqual([SESSION])
  })

  it('does not spend the owed retry on a take that never reached its send', async () => {
    await capsule.record([marker()], NOW)
    // Launch A sends take one; launch B reserves take two but dies while it is still queued.
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION])
    expect(await launch(NOW + 6 * MINUTE, 'launch-b', false)).toEqual([SESSION])
    // Launch C, whose previous run started after the cut, still owes it its second take.
    const c = NOW + 12 * MINUTE
    await capsule.reclaimResumes(c, GONE)
    expect(
      reserved(
        await capsule.beginResume(undefined, 'launch-c', c, { recordedSince: NOW + 6 * MINUTE })
      )
    ).toEqual([SESSION])
  })

  it("expires a cut's takes together, never leaving part of its count", async () => {
    await capsule.record([marker()], NOW)
    const DAY = 24 * 60 * MINUTE
    expect(await launch(NOW, 'first')).toEqual([SESSION])
    expect(await launch(NOW + DAY - MINUTE, 'second')).toEqual([SESSION])
    // The first take is a day old, the second is not: both still count.
    expect(await launch(NOW + DAY + 6 * MINUTE, 'third')).toEqual([])
    // A day after the last, neither counts: the cut falls back to the first-take rule.
    const later = NOW + 2 * DAY
    await capsule.reclaimResumes(later, GONE)
    expect(
      reserved(await capsule.beginResume(undefined, 'old', later, { recordedSince: NOW + 1 }))
    ).toEqual([])
  })

  it("keeps or drops a cut's takes as one when the ledger is trimmed for size", async () => {
    const big = 'x'.repeat(400)
    const taken: Record<string, { at: number; work: string }[]> = {}
    for (let index = 0; index < 1600; index++) {
      taken[`chat-${index}`] = [
        { at: NOW + index, work: `turn:${big}${index}` },
        { at: NOW + index + 1, work: `turn:${big}${index}` }
      ]
    }
    await writeAutomaticRestartLedger(join(directory, 'agent-session-recovery.json'), {
      taken,
      passed: [],
      dismissed: []
    })
    const kept = await readAutomaticReservationLedger(
      join(directory, 'agent-session-recovery.json')
    )
    const counts = Object.values(kept?.taken ?? {}).map((list) => list.length)
    expect(counts.length).toBeLessThan(1600)
    expect(new Set(counts)).toEqual(new Set([2]))
  })

  it('leaves an old offer Orca never took to a person', async () => {
    await capsule.record([marker()], NOW)
    expect(
      reserved(
        await capsule.beginResume(undefined, 'launch', NOW + MINUTE, { recordedSince: NOW + 1 })
      )
    ).toEqual([])
  })

  it('never takes a chat waiting on a person or whose agent may still run', async () => {
    await capsule.record(
      [
        marker({
          activity: {
            state: 'blocked',
            prompts: [{ kind: 'approval', label: 'Run tests?' }],
            tasks: []
          }
        }),
        marker({ sessionId: 'unproven', exitUnproven: true })
      ],
      NOW
    )
    expect(await launch(NOW, 'launch-a')).toEqual([])
  })

  it('leaves a cut this build took or failed to an older build, which still lets a person act', async () => {
    await capsule.record([marker()], NOW)
    await launch(NOW, 'launch-a')
    const ledger = await readAutomaticReservationLedger(
      join(directory, 'agent-session-recovery.json')
    )
    const stored = JSON.parse(
      await readFile(join(directory, 'agent-session-recovery.json'), 'utf8')
    )
    const offer = stored.entries[0].marker as AgentSessionResumeMarker
    expect(ledger && olderBuildTakes(ledger, offer, NOW + 10 * MINUTE)).toBe(false)
    // A person's Resume skips the ledger, in any build.
    await capsule.reclaimResumes(NOW + 10 * MINUTE, GONE)
    expect(reserved(await capsule.beginResume([SESSION], 'manual', NOW + 10 * MINUTE))).toEqual([
      SESSION
    ])
  })
})

/** The automatic rule of the build this one replaces (fafc4f1e730), as an older reader applies it. */
function olderBuildTakes(
  ledger: NonNullable<Awaited<ReturnType<typeof readAutomaticReservationLedger>>>,
  offer: AgentSessionResumeMarker,
  now: number
): boolean {
  const taken = ledger.taken[offer.sessionId] ?? []
  const cut = `${offer.work.kind}:${offer.work.id}`
  return (
    !ledger.passed.includes(`${offer.sessionId}:${offer.teardownId}:${offer.recordedAt}`) &&
    offer.exitUnproven !== true &&
    !taken.some((entry) => entry.work === cut) &&
    taken.filter((entry) => now - entry.at <= AUTOMATIC_CONTINUATION_WINDOW_MS).length < 3
  )
}
