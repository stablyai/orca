import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OfficeSession } from '../../../../shared/offices/office-record'

const WORKTREE = 'repo::/work/app'

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  activate: vi.fn(async (_worktreeId: string, _host?: string) => true)
}))

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(() => undefined, { getState: () => mocks.state })
}))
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

function setState(rows: Record<string, ReturnType<typeof row>[]>, tabIds: string[]): void {
  mocks.state = {
    activeView: 'office',
    activeOfficeId: 'office-1',
    activeWorktreeId: null,
    worktreesByRepo: rows,
    unifiedTabsByWorktree: { [WORKTREE]: tabIds.map((id) => ({ id, contentType: 'terminal' })) },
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
    mocks.state.activeView = 'terminal'
    mocks.state.activeWorktreeId = WORKTREE
    mocks.state.unifiedTabsByWorktree = { [WORKTREE]: [] }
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
  it('brings the office back when the terminal closes while the workspace wakes', async () => {
    setState({ 'repo-ssh': [row('repo-ssh', 'ssh:box')] }, ['term-tab'])
    activationThatLosesTheTab()
    const opened = await openOfficeSession(
      session({
        sessionId: 'terminal:term-tab',
        terminalTabId: 'term-tab',
        executionHostId: 'ssh:box'
      })
    )
    expect(opened).toBe(false)
    expect(mocks.state.openOffice).toHaveBeenCalledWith('office-1')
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
