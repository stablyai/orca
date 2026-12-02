import { describe, expect, it } from 'vitest'
import {
  structuredAgentLaunchRecordFor,
  validRecord
} from './structured-agent-session-launch-record'
import type { StructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'

function intentIn(launchDirectory?: string): StructuredAgentSessionLaunchIntent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record reads only the fields given here.
  return {
    sessionId: 'session-1',
    worktreeId: 'repo-1::/work/repo',
    executionHostId: 'local',
    target: { kind: 'local' },
    agent: 'claude',
    params: {
      envelope: {
        sessionId: 'session-1',
        clientOperationId: 'op-1',
        expectedRuntimeFence: null,
        payloadFingerprint: 'fp'
      },
      worktree: 'repo-1::/work/repo',
      agent: 'claude',
      ...(launchDirectory ? { launchDirectory } : {})
    }
  } as unknown as StructuredAgentSessionLaunchIntent
}

describe('structured launch records', () => {
  it("keep a task group folder, so a retry after reload starts in the group's folder", () => {
    const record = structuredAgentLaunchRecordFor(intentIn('/work/repo/packages/web'), 'failed')

    expect(record.launchDirectory).toBe('/work/repo/packages/web')
    expect(validRecord(JSON.parse(JSON.stringify(record)))).toBe(true)
  })

  it('refuse a stored folder that is not a path', () => {
    const record = structuredAgentLaunchRecordFor(intentIn(), 'failed')

    expect(record).not.toHaveProperty('launchDirectory')
    expect(validRecord({ ...record, launchDirectory: '' })).toBe(false)
    expect(validRecord({ ...record, launchDirectory: 7 })).toBe(false)
  })
})
