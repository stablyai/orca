import { expect, it } from 'vitest'
import type { MemorySnapshot } from '../../shared/diagnostics/process-stats-types'
import { formatMemorySnapshot } from './memory-snapshot-format'

const MB = 1024 * 1024

const baseSnapshot: MemorySnapshot = {
  app: {
    cpu: 1,
    memory: 200 * MB,
    main: { cpu: 0.5, memory: 100 * MB },
    renderer: { cpu: 0.5, memory: 100 * MB },
    other: { cpu: 0, memory: 0 },
    history: []
  },
  worktrees: [],
  host: {
    totalMemory: 64e9,
    freeMemory: 32e9,
    availableMemory: 32e9,
    availableMemorySource: 'free-memory',
    usedMemory: 32e9,
    memoryUsagePercent: 50,
    cpuCoreCount: 8,
    loadAverage1m: 1
  },
  processMemoryMetric: 'rss',
  totalCpu: 1,
  totalMemory: 200 * MB,
  collectedAt: Date.UTC(2026, 0, 1)
}

it('omits teammate lines when no teammate usage is sampled and formats them when present', () => {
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
        chats: [{ agentSessionId: 'chat-1', agent: 'claude', name: null, cpu: 7, memory: 400 * MB }]
      }
    ]
  })
  expect(withTeammates).toContain('teammates: 700 MB')
  expect(withTeammates).toContain('Teammates:\n- Mate  700 MB  12.0%  1 session')
})
