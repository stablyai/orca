import { describe, expect, it } from 'vitest'
import {
  agentSessionRunPlacement,
  withEndedPooledRunPart,
  withRestartByProof
} from './agent-session-run-placement'

const relayed = {
  fence: 3,
  kind: 'relayed',
  relayId: 'relay-1',
  daemon: { instance: 'start-1', pid: 41, startedAtMs: 1_000 },
  agent: { hostId: 'local', pid: 42, processStartTimeMs: null, spawnToken: 'token' }
}

describe('agentSessionRunPlacement', () => {
  it('keeps a pooled run’s workload, so a later app stops the commands it started', () => {
    expect(
      agentSessionRunPlacement({ lastRunPlacement: { ...relayed, workload: 'lease-1' } })
    ).toEqual({ ...relayed, workload: 'lease-1' })
  })

  it('reads a malformed workload as none, keeping the placement', () => {
    expect(agentSessionRunPlacement({ lastRunPlacement: { ...relayed, workload: 7 } })).toEqual(
      relayed
    )
  })
})

describe('withEndedPooledRunPart', () => {
  it('reads a pooled run proven over as ended with its app, so no later open reattaches it', () => {
    const record = { lastRunPlacement: { ...relayed, workload: 'lease-1' } }
    expect(agentSessionRunPlacement(withEndedPooledRunPart(record, 'lease-1'))).toEqual({
      fence: 3,
      kind: 'direct'
    })
  })

  it('leaves a later run, or a chat’s own relayed run, kept', () => {
    const later = { lastRunPlacement: { ...relayed, workload: 'lease-2' } }
    const own = { lastRunPlacement: relayed }
    expect(withEndedPooledRunPart(later, 'lease-1')).toBe(later)
    expect(withEndedPooledRunPart(own, 'lease-1')).toBe(own)
  })
})

describe('withRestartByProof', () => {
  it('marks the named relayed run, and the mark is read back with the placement', () => {
    const marked = withRestartByProof({ lastRunPlacement: relayed }, 'relay-1')
    expect(agentSessionRunPlacement(marked)).toEqual({ ...relayed, restartByProof: true })
    // Marked already: nothing is written again.
    expect(withRestartByProof(marked, 'relay-1')).toBe(marked)
  })

  it('leaves a later run, a run in the app, and a chat with no run as they are', () => {
    const later = { lastRunPlacement: { ...relayed, relayId: 'relay-2' } }
    const direct = { lastRunPlacement: { fence: 4, kind: 'direct' } }
    const none = {}
    expect(withRestartByProof(later, 'relay-1')).toBe(later)
    expect(withRestartByProof(direct, 'relay-1')).toBe(direct)
    expect(withRestartByProof(none, 'relay-1')).toBe(none)
  })

  it('reads any other value of the mark as none, keeping the placement', () => {
    expect(
      agentSessionRunPlacement({ lastRunPlacement: { ...relayed, restartByProof: 'yes' } })
    ).toEqual(relayed)
  })
})
