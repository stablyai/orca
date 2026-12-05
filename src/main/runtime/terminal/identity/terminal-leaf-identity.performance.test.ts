import { expect, it, vi } from 'vitest'
import { buildSyncedLeafRecord } from '../../session-graph/sync-leaf-record'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import { TerminalIdentitySource } from './terminal-identity-source'

function graph(size: number) {
  return new Map(
    Array.from({ length: size }, (_, index) => {
      const tabId = `tab-${index}`
      const leafId = 'leaf'
      const record = buildSyncedLeafRecord({
        leaf: { tabId, leafId, worktreeId: 'wt', paneRuntimeId: index, ptyId: null },
        existing: undefined,
        existingPty: undefined,
        ptyId: null,
        ptyGeneration: 0,
        connected: false,
        writable: false,
        graphSyncedAt: 0
      })
      return [runtimeLeafKey(tabId, leafId), record]
    })
  )
}

// Guards #56835: the graph owner already identifies changed leaves, including a resume.
it.each([100, 1_000])('does not revisit %i processless leaves for one resume', (size) => {
  const source = new TerminalIdentitySource(() => {})
  source.replaceLeaves(graph(size))
  const next = new Map(source.leaves)
  const key = runtimeLeafKey('tab-0', 'leaf')
  next.set(key, { ...next.get(key)!, ptyId: 'resumed', ptyGeneration: 1 })

  const lookup = vi.spyOn(source.leaves, 'get')
  source.replaceLeaves(next, [key])
  expect(lookup).toHaveBeenCalledTimes(1)
  lookup.mockRestore()
})

// Guards #56835: restored panes can reference a stopped PTY that no longer has an archive.
it.each([100, 1_000])(
  'does not carry %i closed, restored sleeper IDs into the next sweep',
  (size) => {
    const source = new TerminalIdentitySource(() => {})
    source.replaceLeaves(graph(size))
    for (const [key, leaf] of source.leaves) {
      source.setHandle(key, {
        handle: key,
        runtimeId: 'runtime',
        rendererGraphEpoch: 0,
        worktreeId: leaf.worktreeId,
        tabId: leaf.tabId,
        leafId: leaf.leafId,
        ptyId: leaf.tabId,
        ptyGeneration: 0
      })
      source.bindLeaf(key, key)
    }
    source.replaceLeaves(new Map(), [...source.leaves.keys()])
    const readArchive = vi.spyOn(source.ptys, 'get')
    expect(source.getSleptPtyIds().size).toBe(0)
    expect(readArchive).not.toHaveBeenCalled()
    readArchive.mockRestore()
  }
)
