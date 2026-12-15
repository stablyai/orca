import { describe, expect, it } from 'vitest'
import { parseRuntimeHostSnapshot } from './runtime-host-resources'

const usage = { cpu: 2, memory: 1_000 }
const reply = {
  app: { ...usage, main: usage, renderer: usage, other: usage, history: [1] },
  host: { totalMemory: 64_000, freeMemory: 1, cpuCoreCount: 8 },
  worktrees: [
    {
      worktreeId: 'repo::/w',
      worktreeName: 'w',
      repoId: 'repo',
      repoName: 'repo',
      ...usage,
      sessions: [{ sessionId: 's', paneKey: 'p', pid: 4, ...usage }, { sessionId: 'bad' }],
      chats: [{ agentSessionId: 'c', agent: 'claude', name: null, ...usage }, { agent: 'x' }],
      history: []
    }
  ],
  teammates: [{ teammateId: 't', name: 'T', sessions: [], history: [], ...usage }],
  processMemoryMetric: 'footprint',
  totalCpu: 4,
  totalMemory: 2_000,
  collectedAt: 9,
  unattributedTerminalCount: 2
}

describe('parseRuntimeHostSnapshot', () => {
  it('keeps a server sample, leaves teammates out and an older server agents-unknown', () => {
    const snapshot = parseRuntimeHostSnapshot(reply)
    expect(snapshot).toEqual({
      app: { ...usage, main: usage, renderer: usage, other: usage, history: [] },
      host: reply.host,
      worktrees: [
        {
          worktreeId: 'repo::/w',
          worktreeName: 'w',
          repoId: 'repo',
          repoName: 'repo',
          ...usage,
          sessions: [{ sessionId: 's', paneKey: 'p', pid: 4, ...usage }],
          chats: [{ agentSessionId: 'c', agent: 'claude', name: null, ...usage }],
          history: []
        }
      ],
      processMemoryMetric: 'footprint',
      totalCpu: 4,
      totalMemory: 2_000,
      collectedAt: 9,
      unattributedTerminalCount: 2
    })
    expect(
      parseRuntimeHostSnapshot({
        ...reply,
        agentProcesses: usage,
        processCommitMetric: 'private-bytes',
        totalPrivateMemory: 5
      })
    ).toMatchObject({
      agentProcesses: usage,
      processCommitMetric: 'private-bytes',
      totalPrivateMemory: 5
    })
  })

  it("never walks an update-needing server's rows", () => {
    const old = Object.defineProperty({}, 'worktrees', { get: () => expect.unreachable() })
    expect(parseRuntimeHostSnapshot(old)).toBeNull()
  })

  it('rejects a reply without worktrees, app or host total', () => {
    expect(parseRuntimeHostSnapshot({ ...reply, worktrees: undefined })).toBeNull()
    expect(parseRuntimeHostSnapshot({ ...reply, app: undefined })).toBeNull()
    expect(parseRuntimeHostSnapshot({ ...reply, host: {} })).toBeNull()
  })
})
