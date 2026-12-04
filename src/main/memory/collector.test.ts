import { expect, it, vi } from 'vitest'
import { collectMemorySnapshot } from './collector'

vi.mock('./host-process-index', () => ({
  enumerateHostProcesses: () =>
    Promise.resolve({
      byPid: new Map(),
      childrenOf: new Map(),
      hasPrivateMemory: false,
      memoryMetric: 'footprint'
    })
}))
vi.mock('./host-memory', () => ({ collectHostMemory: () => Promise.resolve({}) }))

it('rejects a sweep with an empty process table instead of reporting zero usage', async () => {
  const store = { getRepo: () => undefined, getWorktreeMeta: () => undefined }
  await expect(collectMemorySnapshot(store)).rejects.toThrow('memory_snapshot_unavailable')
})
