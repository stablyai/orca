import { describe, expect, it } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { recordPairedReplyParts, toPairedMemoryReply } from './memory-snapshot-paired-reply'

const chat = { agentSessionId: 'c1', agent: 'claude', name: 'Chat', cpu: 2, memory: 500 }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply reads only the fields set here.
const snapshot = {
  app: { cpu: 1, memory: 1_000, history: [1_000] },
  worktrees: [
    {
      worktreeId: 'repo::/mixed',
      worktreeName: 'mixed',
      repoId: 'repo',
      repoName: 'repo',
      cpu: 3,
      memory: 600,
      history: [600],
      sessions: [{ sessionId: 's1', paneKey: 'tab:1', pid: 7, cpu: 1, memory: 100 }],
      chats: [chat]
    },
    {
      worktreeId: 'repo::/chats',
      worktreeName: 'chats',
      repoId: 'repo',
      repoName: 'repo',
      cpu: 2,
      memory: 500,
      history: [500],
      sessions: [],
      chats: [chat]
    }
  ],
  agentProcesses: { cpu: 4, memory: 1_000 },
  totalCpu: 6,
  totalMemory: 2_100,
  collectedAt: 1
} as unknown as MemorySnapshot

describe('the memory snapshot a paired machine receives', () => {
  it('carries terminals only, with terminal totals, history and no restored pane keys', () => {
    recordPairedReplyParts(snapshot, {
      rowsDiffer: true,
      hasChatOnlyRows: true,
      readTerminalHistory: () => [100],
      terminalSeries: [
        { worktreeId: 'repo::/mixed', usage: { cpu: 1, memory: 100, privateMemory: 0 } }
      ],
      hasPrivateMemory: false,
      restoredSessionIds: new Map([['repo::/mixed', new Set(['s1'])]]),
      restoredRows: [0],
      totals: { totalCpu: 2, totalMemory: 1_100 }
    })

    expect(toPairedMemoryReply(snapshot)).toEqual({
      app: { cpu: 1, memory: 1_000, history: [1_000] },
      worktrees: [
        {
          worktreeId: 'repo::/mixed',
          worktreeName: 'mixed',
          repoId: 'repo',
          repoName: 'repo',
          cpu: 1,
          memory: 100,
          history: [100],
          sessions: [{ sessionId: 's1', paneKey: null, pid: 7, cpu: 1, memory: 100 }]
        }
      ],
      totalCpu: 2,
      totalMemory: 1_100,
      collectedAt: 1
    })
  })

  it('preserves browserProcesses and includes them in paired totals while stripping agentProcesses', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply reads only the fields set here.
    const withBrowser = {
      ...snapshot,
      browserProcesses: { cpu: 2, memory: 2_000 },
      totalCpu: 8,
      totalMemory: 4_100
    } as unknown as MemorySnapshot
    recordPairedReplyParts(withBrowser, {
      rowsDiffer: true,
      hasChatOnlyRows: true,
      readTerminalHistory: () => [100],
      terminalSeries: [
        { worktreeId: 'repo::/mixed', usage: { cpu: 1, memory: 100, privateMemory: 0 } }
      ],
      hasPrivateMemory: false,
      restoredSessionIds: new Map([['repo::/mixed', new Set(['s1'])]]),
      restoredRows: [0],
      totals: { totalCpu: 4, totalMemory: 3_100 }
    })

    const reply = toPairedMemoryReply(withBrowser)
    expect(reply.browserProcesses).toEqual({ cpu: 2, memory: 2_000 })
    expect(reply.agentProcesses).toBeUndefined()
    expect(reply.totalCpu).toBe(4)
    expect(reply.totalMemory).toBe(3_100)
  })

  it('keeps agentProcesses, chats, chat-only worktrees and full totals when includeAgents is true, still clearing restored pane keys', () => {
    const withAgents = { ...snapshot }
    recordPairedReplyParts(withAgents, {
      rowsDiffer: true,
      hasChatOnlyRows: true,
      readTerminalHistory: () => [100],
      terminalSeries: [
        { worktreeId: 'repo::/mixed', usage: { cpu: 1, memory: 100, privateMemory: 0 } }
      ],
      hasPrivateMemory: false,
      restoredSessionIds: new Map([['repo::/mixed', new Set(['s1'])]]),
      restoredRows: [0],
      totals: { totalCpu: 2, totalMemory: 1_100 }
    })

    const reply = toPairedMemoryReply(withAgents, { includeAgents: true })
    expect(reply).toEqual({
      app: { cpu: 1, memory: 1_000, history: [1_000] },
      worktrees: [
        {
          worktreeId: 'repo::/mixed',
          worktreeName: 'mixed',
          repoId: 'repo',
          repoName: 'repo',
          cpu: 3,
          memory: 600,
          history: [600],
          sessions: [{ sessionId: 's1', paneKey: null, pid: 7, cpu: 1, memory: 100 }],
          chats: [chat]
        },
        {
          worktreeId: 'repo::/chats',
          worktreeName: 'chats',
          repoId: 'repo',
          repoName: 'repo',
          cpu: 2,
          memory: 500,
          history: [500],
          sessions: [],
          chats: [chat]
        }
      ],
      agentProcesses: { cpu: 4, memory: 1_000 },
      totalCpu: 6,
      totalMemory: 2_100,
      collectedAt: 1
    })
  })

  it('includes zero agentProcesses when includeAgents is true on a zero-agent snapshot so callers can distinguish it from an older server', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reply reads only the fields set here.
    const idle = {
      app: { cpu: 1, memory: 1_000, history: [1_000] },
      worktrees: [],
      processCommitMetric: 'private-bytes',
      totalCpu: 1,
      totalMemory: 1_000,
      totalPrivateMemory: 1_000,
      collectedAt: 2
    } as unknown as MemorySnapshot

    expect(toPairedMemoryReply(idle).agentProcesses).toBeUndefined()
    expect(toPairedMemoryReply(idle, { includeAgents: true }).agentProcesses).toEqual({
      cpu: 0,
      memory: 0,
      privateMemory: 0
    })
  })
})
