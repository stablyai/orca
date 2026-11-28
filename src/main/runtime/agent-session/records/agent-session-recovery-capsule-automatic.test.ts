import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  marker,
  NOW,
  record,
  SESSION,
  turnItem
} from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import * as durableWrite from '../../../filesystem/durable-file-write'
import { crashCutResumeMarker } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-crash-cut-marker'
import { AgentSessionRecoveryCapsule } from './agent-session-recovery-capsule'
import { parseState } from './agent-session-recovery-capsule-entries'
import {
  AUTOMATIC_CONTINUATION_WINDOW_MS,
  readAutomaticReservationLedger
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
const GONE = Number.POSITIVE_INFINITY
const reserved = (markers: readonly { sessionId: string }[]) => markers.map((m) => m.sessionId)

/** One launch reclaims abandoned rows and counts the selected reservations as one batch. */
async function launch(startedAt: number, operationId: string) {
  await capsule.reclaimResumes(startedAt, GONE)
  const taken = await capsule.beginResume(undefined, operationId, startedAt, true)
  return reserved(taken)
}

describe('automatic restart continuation across a crash loop', () => {
  it('retries a cut after a queued reservation and a crash before send admission', async () => {
    await capsule.record([marker()], NOW)
    expect(await launch(NOW + MINUTE, 'launch-a')).toEqual([SESSION])
    // B counts toward the rate before admission, then crashes before the send reaches the agent.
    expect(await launch(NOW + 2 * MINUTE, 'launch-b')).toEqual([SESSION])
    expect(await launch(NOW + 3 * MINUTE, 'launch-c')).toEqual([SESSION])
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

  it('still retries the same cut in a third launch within the age and rate limits', async () => {
    await capsule.record([marker()], NOW)
    expect(await launch(NOW, 'launch-a')).toEqual([SESSION])
    expect(await launch(NOW + 6 * MINUTE, 'launch-b')).toEqual([SESSION])
    expect(await launch(NOW + 12 * MINUTE, 'launch-c')).toEqual([SESSION])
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

  it('leaves an offer older than 30 minutes for manual Resume, even with a recent take', async () => {
    await capsule.record([marker()], NOW)
    const boundary = NOW + 30 * MINUTE
    expect(await launch(boundary, 'still-recent')).toEqual([SESSION])
    expect(await launch(boundary + 1, 'too-old')).toEqual([])
    expect(reserved(await capsule.beginResume([SESSION], 'manual', boundary + 1))).toEqual([
      SESSION
    ])
  })

  it('uses the replaced lease timestamp even when recovering an old unrecorded crash now', async () => {
    const turn = { ...turnItem('crash', 'interrupted'), recovered: true, recoveredAt: NOW }
    const cut = {
      turn,
      recovered: [turn],
      cursor: { epoch: 'epoch', sequence: 1 },
      movedOn: false
    }
    const age = (sessionId: string, lastProvenAliveAt?: number) =>
      crashCutResumeMarker({
        sessionId,
        cut,
        record: record(),
        settledSince: NOW,
        crashedRuntime: 'crashed-runtime',
        lastProvenAliveAt
      })
    const markers = [
      age('offline', NOW - 60 * MINUTE),
      age('unknown'),
      age('clock-went-back', NOW + MINUTE),
      age('far-future', NOW + 31 * MINUTE)
    ].filter((cut) => cut !== null)
    expect(markers.map(({ recordedAt }) => recordedAt)).toEqual([
      NOW - 60 * MINUTE,
      0,
      NOW + MINUTE,
      NOW + 31 * MINUTE
    ])
    await capsule.record(markers, NOW)
    expect(await launch(NOW, 'launch-a')).toEqual(['clock-went-back'])
    expect(reserved(await capsule.beginResume(undefined, 'manual', NOW))).toEqual([
      'offline',
      'unknown',
      'far-future'
    ])
  })

  it('writes the rate ledger once for a multi-chat reservation and never for an empty pass', async () => {
    const markers = Array.from({ length: 20 }, (_, index) => marker({ sessionId: `chat-${index}` }))
    await capsule.record(markers, NOW)
    const writes = vi.spyOn(durableWrite, 'renameDurable')
    try {
      expect(await launch(NOW, 'launch-a')).toEqual(reserved(markers))
      const file = join(directory, 'agent-session-recovery-automatic.json')
      expect(writes.mock.calls.filter(([, target]) => target === file)).toHaveLength(1)
      expect(Object.keys((await readAutomaticReservationLedger(file))?.taken ?? {})).toHaveLength(
        20
      )
      expect(await capsule.beginResume(undefined, 'empty', NOW, true)).toEqual([])
      expect(writes.mock.calls.filter(([, target]) => target === file)).toHaveLength(1)
    } finally {
      writes.mockRestore()
    }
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
    const stored = parseState(
      await readFile(join(directory, 'agent-session-recovery.json'), 'utf8')
    )
    const offer = stored.entries[0]?.marker
    expect(ledger && offer && olderBuildTakes(ledger, offer, NOW + 10 * MINUTE)).toBe(false)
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
