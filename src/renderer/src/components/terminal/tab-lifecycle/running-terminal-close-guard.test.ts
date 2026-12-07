import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { guardRunningTerminalClose } from './running-terminal-close-guard'

const WORKSPACE = 'wt-1'

/** Which PTYs run work; every other PTY has exited. */
const running = vi.hoisted(() => {
  const ptyIds = new Set<string>()
  return { ptyIds }
})

vi.mock('./pty-running-work-probe', () => ({
  probePtyRunningWork: async (ptyIds: readonly string[]) =>
    ptyIds.map((ptyId) => ({
      ptyId,
      verdict: running.ptyIds.has(ptyId) ? 'live' : 'exited',
      timedOut: false,
      remote: false
    }))
}))

// The tab with the resumable agent qualifies on its own; the dev-server tab never does.
vi.mock('./terminal-close-sleep-eligibility', () => ({
  canSleepInsteadOfClosingTab: (_state: unknown, args: { terminalTabId: string }) =>
    args.terminalTabId === 'tab-agent'
}))

vi.mock('./terminal-close-copy-kind', () => ({
  resolveBusyPtyCloseCopyKind: () => 'agent'
}))

function terminalTab(id: string): TerminalTab {
  return {
    id,
    worktreeId: WORKSPACE,
    ptyId: null,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function seedWorkspace(): void {
  useAppStore.setState({
    tabsByWorktree: { [WORKSPACE]: [terminalTab('tab-agent'), terminalTab('tab-dev')] },
    ptyIdsByTabId: { 'tab-agent': ['pty-agent'], 'tab-dev': ['pty-dev'] }
  })
}

async function promptForClosingAgentTab() {
  guardRunningTerminalClose({
    terminalTabId: 'tab-agent',
    worktreeId: WORKSPACE,
    onClose: () => {}
  })
  await vi.waitFor(() => {
    expect(
      useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
    ).not.toBeNull()
  })
  return useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
}

afterEach(() => {
  running.ptyIds.clear()
  useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('guardRunningTerminalClose', () => {
  it('does not offer sleeping the workspace when another tab runs work sleep would lose', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.ptyIds.add('pty-dev')

    const request = await promptForClosingAgentTab()

    expect(request?.canSleepInstead).toBeUndefined()
  })

  it('offers sleeping the workspace when only resumable agents run in it', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')

    const request = await promptForClosingAgentTab()

    expect(request?.canSleepInstead).toBe(true)
  })
})
