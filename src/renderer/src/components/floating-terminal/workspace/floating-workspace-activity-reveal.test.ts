// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import {
  activitySurfaceRevealReady,
  getActivitySurfaceReveal
} from '@/lib/workspace/activation/activity-surface-reveal'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  getFloatingWorkspacePanelAction,
  registerFloatingWorkspaceActivityRevealOwner,
  requestFloatingWorkspaceActivityReveal,
  supersedeFloatingWorkspaceActivityReveal
} from './floating-workspace-activity-reveal'

beforeEach(() => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), floatingTerminalEnabled: true },
    floatingWorkspacePanelOpen: false,
    tabsByWorktree: {
      [worktreeId]: [makeTab({ id: 'target', worktreeId, createdAt: 1 })]
    },
    activeTabIdByWorktree: { [worktreeId]: 'target' },
    activeTabTypeByWorktree: { [worktreeId]: 'terminal' }
  })
})

afterEach(() => {
  supersedeFloatingWorkspaceActivityReveal()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('does not open for a selection interrupted by an independent panel action', () => {
  const unregister = registerFloatingWorkspaceActivityRevealOwner(() =>
    useAppStore.getState().setFloatingWorkspacePanelOpen(true)
  )
  try {
    requestFloatingWorkspaceActivityReveal({
      tabId: 'target',
      signal: getFloatingWorkspacePanelAction(),
      select: () => {
        supersedeFloatingWorkspaceActivityReveal()
        return true
      },
      deliver: () => {},
      onError: (error) => {
        throw error
      }
    })
    expect(useAppStore.getState().floatingWorkspacePanelOpen).toBe(false)
  } finally {
    unregister()
  }
})

it('keeps a canceled reveal through readiness and retires it before a normal revisit', async () => {
  const attempt = new AbortController()
  let delivered = false
  const unregister = registerFloatingWorkspaceActivityRevealOwner(() => {
    useAppStore.getState().setFloatingWorkspacePanelOpen(true)
    attempt.abort()
  })
  try {
    requestFloatingWorkspaceActivityReveal({
      tabId: 'target',
      signal: attempt.signal,
      select: () => true,
      deliver: () => {
        delivered = true
      },
      onError: (error) => {
        throw error
      }
    })
    expect(useAppStore.getState().floatingWorkspacePanelOpen).toBe(true)
    expect(delivered).toBe(false)
    const reveal = getActivitySurfaceReveal('floating', 'target')
    expect(reveal?.tabId).toBe('target')
    activitySurfaceRevealReady(reveal)
    await Promise.resolve()
    expect(getActivitySurfaceReveal('floating', 'target')).toBeUndefined()
  } finally {
    unregister()
  }
})
