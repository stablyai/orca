import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { OfficeSession } from '../../../../shared/offices/office-record'

const WORKTREE = 'repo::/work/app'

type StoreListener = (state: Record<string, unknown>, previous: Record<string, unknown>) => void

const mocks = vi.hoisted(
  (): {
    state: Record<string, unknown>
    listeners: Set<StoreListener>
    activate: Mock<(worktreeId: string, host?: string) => Promise<boolean>>
  } => ({
    state: {},
    listeners: new Set(),
    activate: vi.fn(async (_worktreeId: string, _host?: string) => true)
  })
)

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(() => undefined, {
    getState: () => mocks.state,
    subscribe: (listener: StoreListener) => {
      mocks.listeners.add(listener)
      return () => mocks.listeners.delete(listener)
    }
  })
}))

/** Applies one store update and tells subscribers, as the store does. */
function update(fields: Record<string, unknown>): void {
  const previous = mocks.state
  mocks.state = { ...previous, ...fields }
  for (const listener of mocks.listeners) {
    listener(mocks.state, previous)
  }
}
vi.mock('@/lib/window-activity/use-now', () => ({ useNow: () => 0 }))
vi.mock('@/components/sidebar/workspace-card/activity/useWorktreeAgentRows', () => ({
  useAgentPresentation: () => ''
}))
vi.mock('@/runtime/native-chat/naming/structured-chat-tab-name', () => ({
  readStructuredChatTabName: () => ''
}))
vi.mock('@/lib/workspace/activation/sidebar-worktree-activation', () => ({
  activateWorktreeFromSidebar: mocks.activate
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: () => true
}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  openDesktopStructuredSession: async () => ({ kind: 'opened' })
}))

const { openOfficeSession } = await import('./office-session-view')

const row = (repoId: string, hostId: string) => ({ id: WORKTREE, repoId, hostId })

/** The workspace's open tabs, kept in step with `unifiedTabsByWorktree`. */
let openTabIds: string[] = []
const terminalTab = (id: string) => ({ id, contentType: 'terminal' })

function setState(rows: Record<string, ReturnType<typeof row>[]>, tabIds: string[]): void {
  openTabIds = tabIds
  mocks.state = {
    activeView: 'office',
    activeOfficeId: 'office-1',
    activeWorktreeId: null,
    worktreesByRepo: rows,
    unifiedTabsByWorktree: { [WORKTREE]: tabIds.map(terminalTab) },
    activeGroupIdByWorktree: { [WORKTREE]: 'group-1' },
    groupsByWorktree: { [WORKTREE]: [{ id: 'group-1', activeTabId: tabIds[0] ?? null }] },
    setActiveView: vi.fn((view: string) => {
      mocks.state.activeView = view
    }),
    activateTab: vi.fn(),
    openOffice: vi.fn()
  }
}

/** Activation that opens the workspace, during whose wake the terminal tab closes. */
function activationThatLosesTheTab(afterWake?: () => void): void {
  mocks.activate.mockImplementation(async () => {
    update({ activeView: 'terminal', activeWorktreeId: WORKTREE })
    // Closing the terminal removes only its tab and moves the front to its neighbor in one update.
    openTabIds = openTabIds.filter((id) => id !== 'term-tab')
    update({
      unifiedTabsByWorktree: { [WORKTREE]: openTabIds.map(terminalTab) },
      groupsByWorktree: { [WORKTREE]: [{ id: 'group-1', activeTabId: openTabIds[0] ?? null }] }
    })
    afterWake?.()
    return true
  })
}

function session(fields: Partial<OfficeSession>): OfficeSession {
  return {
    sessionId: 'chat-1',
    agent: 'claude',
    role: 'member',
    worktreeId: WORKTREE,
    startedAt: 0,
    ...fields
  }
}

describe('openOfficeSession', () => {
  beforeEach(() => {
    mocks.activate.mockReset()
    mocks.activate.mockResolvedValue(true)
  })

  it('opens the session on the host it was started on', async () => {
    setState({ 'repo-ssh': [row('repo-ssh', 'ssh:box')] }, ['term-tab'])
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'ssh:box'
      })
    )
    expect(opened).toBe(true)
    expect(mocks.activate).toHaveBeenCalledWith(WORKTREE, 'ssh:box')
    expect(mocks.state.activateTab).toHaveBeenCalledWith('term-tab', { worktreeId: WORKTREE })
  })

  it('stays in the office when an older record names a workspace two hosts list', async () => {
    setState(
      { 'repo-local': [row('repo-local', 'local')], 'repo-ssh': [row('repo-ssh', 'ssh:box')] },
      []
    )
    expect(await openOfficeSession(session({}))).toBe(false)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.state.activeView).toBe('office')
  })

  it('stays in the office when the workspace refuses to open', async () => {
    setState({ 'repo-local': [row('repo-local', 'local')] }, ['term-tab'])
    mocks.activate.mockResolvedValue(false)
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'local'
      })
    )
    expect(opened).toBe(false)
    expect(mocks.state.activeView).toBe('office')
    expect(mocks.state.activateTab).not.toHaveBeenCalled()
  })

  it('stays in the office when the terminal was already closed', async () => {
    setState({ 'repo-local': [row('repo-local', 'local')] }, [])
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'local'
      })
    )
    expect(opened).toBe(false)
    expect(mocks.activate).not.toHaveBeenCalled()
    expect(mocks.state.activeView).toBe('office')
  })
  it.each([
    ['was the last tab', ['term-tab'], null],
    ['was in front, so the close selects its neighbor', ['term-tab', 'neighbor'], 'neighbor'],
    ['was behind another tab', ['neighbor', 'term-tab'], 'neighbor']
  ])(
    'brings the office back when the terminal closes while the workspace wakes and it %s',
    async (_case, tabIds, frontAfterClose) => {
      setState({ 'repo-ssh': [row('repo-ssh', 'ssh:box')] }, tabIds)
      activationThatLosesTheTab()
      const opened = await openOfficeSession(
        session({
          sessionId: 'terminal:term-tab',
          terminalTabId: 'term-tab',
          executionHostId: 'ssh:box'
        })
      )
      expect(opened).toBe(false)
      expect(openTabIds[0] ?? null).toBe(frontAfterClose)
      expect(mocks.state.openOffice).toHaveBeenCalledWith('office-1')
      expect(mocks.listeners.size).toBe(0)
    }
  )

  it('leaves a tab picked in the workspace alone when the terminal closes while it wakes', async () => {
    setState({ 'repo-ssh': [row('repo-ssh', 'ssh:box')] }, ['term-tab', 'neighbor', 'other-tab'])
    activationThatLosesTheTab(() => {
      // The picked tab is still open in the workspace; the close landed on its neighbor.
      expect(openTabIds).toEqual(['neighbor', 'other-tab'])
      update({ groupsByWorktree: { [WORKTREE]: [{ id: 'group-1', activeTabId: 'other-tab' }] } })
    })
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'ssh:box'
      })
    )
    expect(opened).toBe(false)
    expect(mocks.state.openOffice).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
  })

  it('leaves a later navigation alone when the terminal closes while the workspace wakes', async () => {
    setState({ 'repo-ssh': [row('repo-ssh', 'ssh:box')] }, ['term-tab'])
    activationThatLosesTheTab(() => {
      mocks.state.activeView = 'tasks'
    })
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'ssh:box'
      })
    )
    expect(opened).toBe(false)
    expect(mocks.state.openOffice).not.toHaveBeenCalled()
  })
})
