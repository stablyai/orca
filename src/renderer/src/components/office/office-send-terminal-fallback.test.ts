import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Office } from '../../../../shared/offices/office-record'

const WORKTREE = 'repo::/work/app'

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  launch: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: mocks.launch
}))
vi.mock('@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut', () => ({
  readNewAgentTabDefault: () => 'claude'
}))

const { sendOfficePost } = await import('./office-send')

const office: Office = {
  id: 'office-1',
  name: 'Office',
  createdAt: 0,
  members: [{ agent: 'claude', enabled: true }],
  bot: { mode: 'off' },
  runsIn: { worktreeId: WORKTREE, executionHostId: 'runtime:env-1' },
  posts: []
}

/** A launch that waited for its host, which declined the chat and opened a terminal instead. */
function hostFellBackToTerminal(
  settled: { kind: 'terminal'; tabId?: string },
  completionTabId?: string
): void {
  mocks.launch.mockReturnValue({
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: Promise.resolve(settled),
    ...(completionTabId
      ? {
          terminalCompletion: Promise.resolve({
            outcome: { status: 'created' },
            tabId: completionTabId
          })
        }
      : {})
  })
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('an office launch that falls back to a terminal', () => {
  beforeEach(() => {
    mocks.launch.mockReset()
    mocks.state = {
      offices: [office],
      repos: [{ id: 'repo', displayName: 'App' }],
      worktreesByRepo: { repo: [{ id: WORKTREE, repoId: 'repo', hostId: 'runtime:env-1' }] },
      agentTaskGroupsByWorkspace: {},
      addOfficePost: () => 'post-1',
      addOfficePostSession: vi.fn()
    }
  })

  it('records the terminal its settlement reports, so its reply reaches the next prompt', async () => {
    hostFellBackToTerminal({ kind: 'terminal', tabId: 'term-tab' })
    expect(sendOfficePost({ officeId: 'office-1', text: 'hello', to: null })).toEqual({ ok: true })
    await flush()

    expect(mocks.state.addOfficePostSession).toHaveBeenCalledWith(
      'office-1',
      'post-1',
      expect.objectContaining({ sessionId: 'terminal:term-tab', terminalTabId: 'term-tab' })
    )
  })

  it('records the tab the terminal completion names when the settlement reports none', async () => {
    hostFellBackToTerminal({ kind: 'terminal' }, 'completed-tab')
    sendOfficePost({ officeId: 'office-1', text: 'hello', to: null })
    await flush()

    expect(mocks.state.addOfficePostSession).toHaveBeenCalledWith(
      'office-1',
      'post-1',
      expect.objectContaining({ terminalTabId: 'completed-tab' })
    )
  })
})
