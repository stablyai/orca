import { expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

// PR #69511: a scoped activation searched the mapped bucket a second time for its own stamp.
it.each([100, 1_000])('looks up and updates the last of %i tabs without rescanning', (size) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const store = createTestStore()
    let reads = 0
    const tabs = Array.from({ length: size }, (_, i): Tab => ({
      get id() {
        if (i !== size - 1) {
          reads++
        }
        return String(i)
      },
      worktreeId: 'a',
      groupId: 'g',
      contentType: 'terminal',
      entityId: String(i),
      label: 'Terminal',
      customLabel: null,
      color: null,
      sortOrder: i,
      createdAt: 1,
      isPinned: false,
      isPreview: false
    }))
    store.setState({
      activeWorktreeId: 'a',
      unifiedTabsByWorktree: { a: tabs },
      activeGroupIdByWorktree: { a: 'g' },
      groupsByWorktree: {
        a: [{ id: 'g', worktreeId: 'a', activeTabId: '0', tabOrder: tabs.map((t) => t.id) }]
      }
    })
    reads = 0
    store.getState().activateTab(String(size - 1), { worktreeId: 'a' })
    // Two activation passes plus five ID reads per unchanged tab for store bookkeeping.
    expect(reads).toBeLessThanOrEqual(7 * (size - 1))
    expect(store.getState().unifiedTabsByWorktree.a?.at(-1)?.lastFocusedAt).toBe(Date.now())
  } finally {
    vi.useRealTimers()
  }
})
