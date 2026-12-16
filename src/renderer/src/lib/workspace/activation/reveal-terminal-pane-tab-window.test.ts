import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { revealTerminalPane } from './reveal-terminal-pane'

const local = vi.hoisted(() => ({
  activateAndRevealWorkspace: vi.fn(() => true),
  activateTabAndFocusPane: vi.fn(),
  activateTerminalTabOnOwner: vi.fn(),
  findKnownWorktreeById: vi.fn((): { hostId?: ExecutionHostId } | undefined => undefined)
}))

vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: local.activateAndRevealWorkspace
}))
vi.mock('@/lib/workspace/tabs/activate-tab-and-focus-pane', () => ({
  activateTabAndFocusPane: local.activateTabAndFocusPane
}))
vi.mock('@/lib/workspace/tabs/terminal-tab-owner-activation', () => ({
  activateTerminalTabOnOwner: local.activateTerminalTabOnOwner
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/store/slices/worktrees/listing/detected-worktree-meta', () => ({
  findKnownWorktreeById: local.findKnownWorktreeById
}))

const worktreeId = 'repo-1::/repos/app/feature'
const leafId = '0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b'
const select = vi.fn(async () => ({ ok: true }))
const reveal = (tabId: string): boolean =>
  revealTerminalPane({ worktreeId, tabId, leafId, executionHostId: null })

function expectFocusedHere(tabId: string): void {
  expect(local.activateAndRevealWorkspace).toHaveBeenCalledWith(worktreeId, undefined)
  expect(local.activateTabAndFocusPane).toHaveBeenCalledWith(tabId, leafId, {
    flashFocusedPane: true
  })
}

describe('revealing a terminal tab that another window draws', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    local.findKnownWorktreeById.mockReturnValue(undefined)
    // This is the main window; tab-T was moved to window tab-1.
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'main', select } } })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, worktreeId)]: [
          { windowKey: 'tab-1', tabIds: ['tab-T'] }
        ]
      }
    })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    vi.unstubAllGlobals()
  })

  it('raises that window on the tab instead of focusing it here', () => {
    expect(reveal('tab-T')).toBe(true)
    expect(select).toHaveBeenCalledExactlyOnceWith(
      { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: worktreeId },
      { focus: true, tabId: 'tab-T' }
    )
    expect(local.activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(local.activateTabAndFocusPane).not.toHaveBeenCalled()
  })

  it('focuses a tab this window draws here, as before', () => {
    expect(reveal('tab-M')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expectFocusedHere('tab-M')
  })

  it('focuses here when the client has no window ownership api', () => {
    vi.stubGlobal('window', { api: {} })
    expect(reveal('tab-T')).toBe(true)
    expectFocusedHere('tab-T')
  })

  it('focuses here in the window that draws the tab', () => {
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'tab-1', select } } })
    expect(reveal('tab-T')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expectFocusedHere('tab-T')
  })

  it('resolves the SSH host of a workspace when the caller passes no host', () => {
    const sshHost = 'ssh:box'
    local.findKnownWorktreeById.mockReturnValue({ hostId: sshHost })
    vi.stubGlobal('window', { api: { ownership: { windowKey: 'ws-W', select } } })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf(sshHost, worktreeId)]: 'ws-W' },
      splitByWorkspace: {
        [workspaceIdentityOf(sshHost, worktreeId)]: [{ windowKey: 'tab-1', tabIds: ['tab-T'] }]
      }
    })

    expect(reveal('tab-M')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expectFocusedHere('tab-M')

    expect(reveal('tab-T')).toBe(true)
    expect(select).toHaveBeenCalledExactlyOnceWith(
      { hostId: sshHost, workspaceKey: worktreeId },
      { focus: true, tabId: 'tab-T' }
    )
  })
})
