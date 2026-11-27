import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import { applyUnownedFileExplorerCleanup } from './file-explorer-watcher-reconcile'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

const removals: FsChangeEvent[] = [
  { kind: 'delete', absolutePath: '/w2/d' },
  { kind: 'rename', absolutePath: '/w2/f', oldAbsolutePath: '/w2/e' }
]

describe('applyUnownedFileExplorerCleanup', () => {
  it('clears the workspace reveal and expansions under removed paths', () => {
    useAppStore.setState({
      pendingExplorerReveal: { worktreeId: 'W2', filePath: '/w2/d/x', requestId: 1 },
      expandedDirs: { W2: new Set(['/w2/d', '/w2/e']) }
    })

    applyUnownedFileExplorerCleanup('W2', '/w2', removals)

    expect(useAppStore.getState().pendingExplorerReveal).toBeNull()
    expect([...useAppStore.getState().expandedDirs.W2]).toEqual([])
  })

  it("keeps another workspace's reveal at the same path", () => {
    const reveal = { worktreeId: 'W1', filePath: '/w2/d/x', requestId: 1 }
    useAppStore.setState({ pendingExplorerReveal: reveal })

    applyUnownedFileExplorerCleanup('W2', '/w2', removals)

    expect(useAppStore.getState().pendingExplorerReveal).toEqual(reveal)
  })
})
