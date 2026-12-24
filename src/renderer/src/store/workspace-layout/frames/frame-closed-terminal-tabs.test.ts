import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '../../types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'
import { createFrameClosedTerminalTabs } from './frame-closed-terminal-tabs'

// Losing these for a live tab breaks its SSH reconnect and drops its unread mark.
it('drops the records of tabs main closed, and keeps those of missing tabs and moved panes', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only the row's id.
  const shownElsewhere = { id: 'elsewhere' } as TerminalTab
  const ids = ['closed', 'missing', 'elsewhere']
  const state: AppState = {
    ...useAppStore.getState(),
    tabsByWorktree: { other: [shownElsewhere] },
    lastKnownRelayPtyIdByTabId: Object.fromEntries(ids.map((id) => [id, `relay-${id}`])),
    unreadTerminalTabs: Object.fromEntries(ids.map((id) => [id, true])),
    cacheTimerByKey: Object.fromEntries(
      [...ids.map((id) => `${id}:leaf`), 'closed:moved'].map((key) => [key, 1])
    )
  }
  const close = { reason: 'pty-exit', closedAt: 1 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only these workspace fields.
  const cache = {
    ws: {
      worktreeId: 'ws',
      closedTerminalTabs: { closed: close, elsewhere: close },
      tabs: [{ kind: 'terminal', entityId: 'target', terminal: { panes: [{ leafId: 'moved' }] } }]
    }
  } as unknown as WorkspaceLayoutCache
  const closes = createFrameClosedTerminalTabs()
  closes.noteFrame(
    { type: 'records', epoch: 'e', seq: 1, workspaces: [] },
    new Map([['ws', undefined]]),
    cache
  )

  const after = { ...state, ...closes.take(state, state, cache) }

  expect(Object.keys(after.lastKnownRelayPtyIdByTabId)).toEqual(['missing', 'elsewhere'])
  expect(Object.keys(after.unreadTerminalTabs)).toEqual(['missing', 'elsewhere'])
  expect(Object.keys(after.cacheTimerByKey)).toEqual([
    'missing:leaf',
    'elsewhere:leaf',
    'closed:moved'
  ])
})
