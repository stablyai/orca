import { describe, expect, it } from 'vitest'
import { parseWorkspaceSession } from '../../../../../shared/workspace-session/workspace-session-schema'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { buildHydratedTabState } from '@/store/slices/tabs/tabs-hydration'
import { buildPersistedUnifiedTabSessionData } from './workspace-session-unified-tabs'

const tab = (id: string, groupId: string): Tab => ({
  id,
  entityId: id,
  groupId,
  worktreeId: 'w1',
  contentType: 'terminal',
  label: id,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

const group = (id: string, tabId: string, floating?: true): TabGroup => ({
  id,
  worktreeId: 'w1',
  activeTabId: tabId,
  tabOrder: [tabId],
  ...(floating ? { floating } : {})
})

describe('floating tab group persistence', () => {
  it('keeps the floating marker through save, parse and hydrate', () => {
    const persisted = buildPersistedUnifiedTabSessionData({
      unifiedTabsByWorktree: { w1: [tab('t1', 'g-main'), tab('t2', 'g-float')] },
      groupsByWorktree: { w1: [group('g-main', 't1'), group('g-float', 't2', true)] },
      layoutByWorktree: {
        w1: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'g-main' },
          second: { type: 'leaf', groupId: 'g-float' }
        }
      },
      activeGroupIdByWorktree: {}
    })
    const parsed = parseWorkspaceSession({
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      ...persisted
    })
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }

    const hydrated = buildHydratedTabState(parsed.value, new Set(['w1']))

    expect(hydrated.groupsByWorktree.w1.find((entry) => entry.id === 'g-float')?.floating).toBe(
      true
    )
  })
})
