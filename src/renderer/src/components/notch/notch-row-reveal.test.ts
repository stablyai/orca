import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/ipc-events/terminal/terminal-pane-reveal-ipc-bridge', () => ({
  revealHostTerminalPane: vi.fn()
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealWorkspace: vi.fn()
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: vi.fn(),
  activateStructuredAgentSessionTabOnOwner: vi.fn()
}))

import { revealNotchRow, type NotchRowRevealDeps } from './notch-row-reveal'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'

function deps(overrides: Partial<NotchRowRevealDeps> = {}): NotchRowRevealDeps {
  return {
    revealTerminal: vi.fn(() => true),
    revealWorkspace: vi.fn(() => true),
    activateChat: vi.fn(() => true),
    activateChatOnOwner: vi.fn(),
    ...overrides
  }
}

describe('revealNotchRow', () => {
  it('reveals a terminal row through the shared terminal reveal', () => {
    const d = deps()
    revealNotchRow({ repoId: 'r', worktreeId: 'w', tabId: 'tab-1', leafId: 'leaf' }, d)
    expect(d.revealTerminal).toHaveBeenCalledWith({
      worktreeId: 'w',
      tabId: 'tab-1',
      leafId: 'leaf',
      executionHostId: null
    })
    expect(d.activateChat).not.toHaveBeenCalled()
  })

  it('opens the conversation for a native-chat row instead of a terminal', () => {
    const d = deps()
    const tabId = structuredAgentSessionTabId('chat-1')
    revealNotchRow({ repoId: 'r', worktreeId: 'w', tabId, leafId: 'leaf' }, d)
    expect(d.revealWorkspace).toHaveBeenCalledWith('w')
    expect(d.activateChat).toHaveBeenCalledWith({ worktreeId: 'w', sessionId: 'chat-1' })
    expect(d.revealTerminal).not.toHaveBeenCalled()
  })

  it('asks the owner to open a chat this window has not mounted yet', () => {
    const d = deps({ activateChat: vi.fn(() => false) })
    revealNotchRow(
      { repoId: 'r', worktreeId: 'w', tabId: structuredAgentSessionTabId('chat-2'), leafId: null },
      d
    )
    expect(d.activateChatOnOwner).toHaveBeenCalledWith('w', 'chat-2')
  })

  it('stops when the workspace is not in this window', () => {
    const d = deps({ revealWorkspace: vi.fn(() => false) })
    revealNotchRow(
      { repoId: 'r', worktreeId: 'w', tabId: structuredAgentSessionTabId('chat-3'), leafId: null },
      d
    )
    expect(d.activateChat).not.toHaveBeenCalled()
  })
})
