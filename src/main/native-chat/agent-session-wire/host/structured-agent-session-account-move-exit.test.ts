import { expect, it } from 'vitest'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { relayed } from './testing/provider-relay-kept-run.test-fixture'
import { moveExitProved } from './structured-agent-session-account-move-exit'

function releasedChat() {
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    lastRunPlacement: { kind: 'direct', fence: 3 }
  })
  record.lease.runtimeFence = 4
  record.lease.deathEvidence = {
    kind: 'exit-observed',
    detail: 'closed',
    observedAt: 1,
    ownerFence: 3
  }
  return record
}

it('requires evidence for the same released run, even after a kill was delivered', async () => {
  const prior = releasedChat()
  const record = releasedChat()
  expect(await moveExitProved(record, 100, prior)).toBe(true)
  record.lease.unreconciled = true
  expect(await moveExitProved(record, 100, prior)).toBe(false)
  record.lease.unreconciled = false
  record.lease.deathEvidence!.kind = 'kill-delivered'
  expect(await moveExitProved(record, 100, prior)).toBe(false)
  record.lease.deathEvidence!.kind = 'pid-absent'
  record.lease.deathEvidence!.ownerFence = 2
  expect(await moveExitProved(record, 100, prior)).toBe(false)
  record.lastRunPlacement = { kind: 'direct', fence: 2 }
  expect(await moveExitProved(record, 100, prior)).toBe(false)
})

it('never substitutes a shared server exit for a lost or replaced chat workload', async () => {
  const prior = releasedChat()
  const run = { ...relayed(1, 2), workload: 'first', rootExited: true as const }
  prior.lastRunPlacement = run
  const record = releasedChat()
  record.lastRunPlacement = { ...run, outcomeLost: true }
  expect(await moveExitProved(record, 100, prior)).toBe(false)
  record.lastRunPlacement = { ...run, workload: 'second' }
  expect(await moveExitProved(record, 100, prior)).toBe(false)
})
