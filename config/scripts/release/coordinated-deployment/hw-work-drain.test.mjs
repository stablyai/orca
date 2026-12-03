import { expect, it } from 'vitest'
import { assertHwWorkDrained } from './hw-work-drain.mjs'

const now = 100_000
const expected = {
  deploymentId: 'rollout',
  incumbentId: 'boot-id:pid:start-time',
  leaseId: 'drain-lease',
  workloads: ['site-queue']
}

function evidence() {
  return {
    ...expected,
    observedAtMs: now - 100,
    admissionHeldUntilMs: now + 125_000,
    workloads: [
      'terminalSessions',
      'nativeChats',
      'automationRuns',
      'orchestrationWorkers',
      'backgroundJobs',
      'externalJobs',
      'site-queue'
    ].map((workload) => ({ workload, inFlight: 0, admissionClosed: true }))
  }
}

it('accepts fresh proof for every source under the current incumbent lease', () => {
  expect(() => assertHwWorkDrained(expected, evidence(), now)).not.toThrow()
})

it('rejects missing, duplicated, open, unknown, or busy workload sources', () => {
  const observed = evidence()
  const [{ workload }, ...other] = observed.workloads
  for (const reports of [
    other,
    [...observed.workloads, observed.workloads[0]],
    [...other, { workload, inFlight: 0, admissionClosed: false }],
    [...other, { workload, inFlight: null, admissionClosed: true }],
    [...other, { workload, inFlight: 1, admissionClosed: true }]
  ]) {
    expect(() => assertHwWorkDrained(expected, { ...observed, workloads: reports }, now)).toThrow()
  }
})

it('rejects proof from a different incumbent or a stale or expiring lease', () => {
  const observed = evidence()
  for (const replacement of [
    { incumbentId: 'another-incumbent' },
    { deploymentId: 'another-deployment' },
    { leaseId: 'another-lease' },
    { observedAtMs: now - 5_001 },
    { observedAtMs: now + 1 },
    { admissionHeldUntilMs: now + 119_999 }
  ]) {
    expect(() => assertHwWorkDrained(expected, { ...observed, ...replacement }, now)).toThrow()
  }
})
