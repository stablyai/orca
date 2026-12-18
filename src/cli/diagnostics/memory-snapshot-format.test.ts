import { describe, expect, it } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { formatMemorySnapshot } from './memory-snapshot-format'

const MB = 1024 * 1024

function makeSnapshot(overrides: Partial<MemorySnapshot> = {}): MemorySnapshot {
  return {
    app: {
      cpu: 1.2,
      memory: 1_073_741_824,
      main: { cpu: 0.4, memory: 268_435_456 },
      renderer: { cpu: 0.6, memory: 536_870_912 },
      other: { cpu: 0.2, memory: 268_435_456 },
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 34_359_738_368,
      freeMemory: 8_589_934_592,
      availableMemory: 17_179_869_184,
      availableMemorySource: 'free-memory',
      usedMemory: 17_179_869_184,
      memoryUsagePercent: 50,
      cpuCoreCount: 10,
      loadAverage1m: 1.5
    },
    processMemoryMetric: 'footprint',
    totalCpu: 1.2,
    totalMemory: 1_073_741_824,
    collectedAt: 1_700_000_000_000,
    ...overrides
  }
}

describe('formatMemorySnapshot', () => {
  it('prints measured host CPU separately from process CPU, including measured idle', () => {
    const snapshot = makeSnapshot()
    expect(formatMemorySnapshot(snapshot)).not.toContain('hostCpu:')
    snapshot.host.cpuUsagePercent = null
    expect(formatMemorySnapshot(snapshot)).not.toContain('hostCpu:')
    snapshot.host.cpuUsagePercent = 0
    expect(formatMemorySnapshot(snapshot)).toContain('totalCpu: 1.2%\nhostCpu: 0.0%')
  })

  it('omits teammate lines when no teammate usage is sampled and formats them when present', () => {
    const baseSnapshot = makeSnapshot({
      app: {
        cpu: 1,
        memory: 200 * MB,
        main: { cpu: 0.5, memory: 100 * MB },
        renderer: { cpu: 0.5, memory: 100 * MB },
        other: { cpu: 0, memory: 0 },
        history: []
      },
      processMemoryMetric: 'rss',
      totalCpu: 1,
      totalMemory: 200 * MB
    })
    const withoutTeammates = formatMemorySnapshot(baseSnapshot)
    expect(withoutTeammates).not.toContain('teammates:')
    expect(withoutTeammates).not.toContain('Teammates:')

    const withTeammates = formatMemorySnapshot({
      ...baseSnapshot,
      totalCpu: 13,
      totalMemory: 900 * MB,
      teammates: [
        {
          teammateId: 'usr_mate',
          name: 'Mate',
          cpu: 12,
          memory: 700 * MB,
          history: [],
          sessions: [
            { sessionId: 'teammate-terminal:1', paneKey: null, pid: 201, cpu: 5, memory: 300 * MB }
          ],
          chats: [
            { agentSessionId: 'chat-1', agent: 'claude', name: null, cpu: 7, memory: 400 * MB }
          ]
        }
      ]
    })
    expect(withTeammates).toContain('teammates: 700 MB')
    expect(withTeammates).toContain('Teammates:\n- Mate  700 MB  12.0%  1 session')
  })

  it('omits browserProcesses when absent and prints it when present', () => {
    const withoutBrowsers = formatMemorySnapshot(makeSnapshot())
    expect(withoutBrowsers).not.toContain('browserProcesses:')

    const withBrowsers = formatMemorySnapshot(
      makeSnapshot({
        browserProcesses: { cpu: 3.5, memory: 2_147_483_648 },
        totalCpu: 4.7,
        totalMemory: 3_221_225_472
      })
    )
    expect(withBrowsers).toContain('browserProcesses: 2.0 GB')
    expect(withBrowsers).toContain('totalMemory: 3.0 GB')
  })

  it('picks the unit and precision after rounding', () => {
    const output = formatMemorySnapshot(
      makeSnapshot({
        totalMemory: 1_073_500_000,
        browserProcesses: { cpu: 0, memory: 1_048_300 },
        agentProcesses: { cpu: 0, memory: 10_690_000_000 }
      })
    )
    expect(output).toContain('totalMemory: 1.0 GB')
    expect(output).toContain('browserProcesses: 1.0 MB')
    expect(output).toContain('agentProcesses: 10 GB')
  })

  it('says "1 more worktree" when one worktree is past the top ten', () => {
    const worktrees = Array.from({ length: 11 }, (_, index) => ({
      worktreeId: `wt-${index}`,
      worktreeName: `wt-${index}`,
      repoId: 'repo',
      repoName: 'repo',
      sessions: [],
      history: [],
      cpu: 0,
      memory: 1_000_000 * (index + 1)
    }))
    expect(formatMemorySnapshot(makeSnapshot({ worktrees }))).toMatch(/\.\.\. 1 more worktree$/)
  })
})
