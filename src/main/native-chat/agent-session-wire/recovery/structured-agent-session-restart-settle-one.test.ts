import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import { marker, NOW } from './testing/structured-agent-session-restart-resume.test-fixture'
import { createRestartCustody } from './structured-agent-session-restart-custody'
import { createStructuredAgentSessionRestartFailureLedger } from './structured-agent-session-restart-failure-ledger'
import { restartContinueOne } from './structured-agent-session-restart-continue-one'
import {
  resumeStructuredAgentSessionsFromRestart,
  StructuredAgentSessionResumeAdmission
} from './structured-agent-session-restart-resume-runner'
import type { StructuredAgentSessionContinuationDeps } from './structured-agent-session-restart-continuation'
import type { ContinuationSubmission } from './structured-agent-session-continuation-verdict'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'

// The capsule, failure ledger, runner and admission as the host uses them; only the provider's
// handover and verdict are stand-ins.

const logger = { warn: () => {}, error: () => {} }
const enqueue = <T>(operation: () => Promise<T>) => operation()
const offer = (sessionId: string): AgentSessionResumeMarker =>
  marker({ sessionId, work: { kind: 'turn', id: `turn-${sessionId}` } })

let directory: string
let capsule: AgentSessionRecoveryCapsule

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-restart-settle-'))
  capsule = new AgentSessionRecoveryCapsule(directory)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

const failures = () =>
  createStructuredAgentSessionRestartFailureLedger({
    capsule,
    getRecord: () => null,
    retryable: () => true,
    deliveredSince: async () => false,
    savedByNewerOrca: () => false,
    logger,
    now: () => NOW,
    enqueue
  })

function provider(settled: (sessionId: string) => Promise<ContinuationSubmission>) {
  return (): StructuredAgentSessionContinuationDeps => ({
    currentFence: () => 1,
    send: async () => ({ ok: true, value: { submission: { dispatchState: 'pending' } } }),
    awaitHandedOver: async () => ({ dispatchState: 'pending' }),
    awaitSettlement: settled,
    awaitDispatched: async () => undefined,
    note: async () => {},
    liftRestartHold: async () => {},
    logger
  })
}

describe('settling each chat as its outcome is known', () => {
  it.each([false, true])(
    "makes one chat's acceptance and another's refusal durable while a third waits (first writes fail: %s)",
    async (writeFails) => {
      await capsule.record([offer('a'), offer('b'), offer('c')], NOW)
      const reserved = await capsule.beginResume(undefined, 'pass', NOW, true)
      if (writeFails) {
        vi.spyOn(capsule, 'completeResume').mockRejectedValueOnce(new Error('write failed'))
        vi.spyOn(capsule, 'failResume').mockRejectedValueOnce(new Error('write failed'))
      }
      const markers = new Map(reserved.map((entry) => [entry.sessionId, entry]))
      const ledger = failures()
      const held = Promise.withResolvers<ContinuationSubmission>()
      const verdicts: Promise<void>[] = []
      const continueOne = restartContinueOne({
        deps: provider((sessionId) =>
          sessionId === 'a'
            ? held.promise
            : Promise.resolve(
                sessionId === 'b'
                  ? { dispatchState: 'accepted' }
                  : { dispatchState: 'rejected', reason: 'hostStopped' }
              )
        ),
        settled: (outcome, { operationId, marker: offered }) =>
          ledger.settleOne(operationId, outcome, { marker: offered, latestPrompt: 'prompt' }),
        verdicts
      })
      const running = resumeStructuredAgentSessionsFromRestart(
        {
          admission: new StructuredAgentSessionResumeAdmission(6),
          consumeMarker: async (sessionId) => markers.has(sessionId),
          resume: async (sessionId) =>
            continueOne(markers.get(sessionId)!, `c-${sessionId}`, 'pass')
        },
        reserved.map((entry) => ({
          sessionId: entry.sessionId,
          workspaceId: 'w',
          agent: 'codex' as const,
          work: entry.work,
          trigger: 'crash' as const,
          recordedAt: NOW,
          latestPrompt: 'prompt',
          executionHostId: 'local' as const,
          workspaceKind: 'git-worktree' as const
        })),
        'launch'
      )
      await running
      await Promise.all(verdicts.slice(1))
      if (writeFails) {
        expect(await capsule.listFailed(NOW)).toEqual([])
      }
      await ledger.flushUnwritten()
      expect((await capsule.listFailed(NOW)).map((f) => f.marker.sessionId)).toEqual(['c'])
      // B is done (no longer offered); C can be retried by name; A still belongs to the pass.
      expect(await capsule.list(NOW)).toEqual([])
      expect((await capsule.beginResume(['c'], 'retry', NOW)).map((m) => m.sessionId)).toEqual([
        'c'
      ])
      held.resolve({ dispatchState: 'accepted' })
      await Promise.all(verdicts)
      // A run that dies now loses nothing: after reclaim only the retried C is offered.
      await capsule.reclaimResumes(NOW, Number.POSITIVE_INFINITY)
      expect((await capsule.list(NOW)).map((m) => m.sessionId)).toEqual([])
      expect((await capsule.listFailed(NOW)).map((f) => f.marker.sessionId)).toEqual(['c'])
    }
  )
})

describe('restart reservation custody', () => {
  it("never reclaims this process's own reservation, nor a live process's newer one", async () => {
    const custody = createRestartCustody({
      capsule,
      enqueue,
      logger,
      now: () => NOW,
      startedAt: NOW
    })
    await capsule.record([offer('mine'), offer('gone'), offer('live')], NOW)
    const release = capsule.holdResume('my-action')
    await capsule.beginResume(['mine'], 'my-action', NOW + 1)
    await capsule.beginResume(['gone'], 'dead-run', NOW - 1)
    await capsule.beginResume(['live'], 'other-process', NOW + 2)
    await custody.reclaim()
    expect((await capsule.list(NOW + 3)).map((m) => m.sessionId)).toEqual(['gone'])

    const pastLease = NOW + 11 * 60_000
    expect(await capsule.beginResume(['mine'], 'competing-action', pastLease)).toEqual([])
    expect((await capsule.list(pastLease)).map((m) => m.sessionId)).toEqual(['gone', 'live'])
    await capsule.completeResume('my-action', ['mine'], pastLease)
    release()
    expect((await capsule.list(pastLease)).map((m) => m.sessionId)).toEqual(['gone', 'live'])
  })

  it('tries a failed reclaim once more before giving the row to its lease', async () => {
    const custody = createRestartCustody({
      capsule,
      enqueue,
      logger,
      now: () => NOW,
      startedAt: NOW
    })
    await capsule.record([offer('gone')], NOW)
    await capsule.beginResume(['gone'], 'dead-run', NOW - 1)
    const real = capsule.reclaimResumes.bind(capsule)
    vi.spyOn(capsule, 'reclaimResumes')
      .mockRejectedValueOnce(new Error('busy'))
      .mockImplementation(real)
    await custody.reclaim()
    expect((await capsule.list(NOW)).map((m) => m.sessionId)).toEqual(['gone'])
  })
})
