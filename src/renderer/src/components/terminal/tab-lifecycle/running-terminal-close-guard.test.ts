import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useRunningTerminalCloseConfirmStore } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { guardRunningTerminalClose } from './running-terminal-close-guard'

const WORKSPACE = 'wt-1'

/** Which PTYs run work; every other PTY has exited. */
const running = vi.hoisted(() => {
  const ptyIds = new Set<string>()
  /** When set, a probe of the whole workspace never answers, as with a stalled remote host. */
  const stall = { workspace: false, idleRescan: false }
  return { ptyIds, stall }
})

vi.mock('./pty-running-work-probe', () => ({
  probePtyRunningWork: async (ptyIds: readonly string[]) =>
    (running.stall.workspace && ptyIds.length > 1) ||
    (running.stall.idleRescan && ptyIds.length === 1 && ptyIds[0] === 'pty-dev')
      ? new Promise<never>(() => {})
      : ptyIds.map((ptyId) => ({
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

function closeAgentTab(onClose: () => void = () => {}): void {
  guardRunningTerminalClose({ terminalTabId: 'tab-agent', worktreeId: WORKSPACE, onClose })
}

function shownPrompt() {
  return useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  running.stall.workspace = false
  running.stall.idleRescan = false
  running.ptyIds.clear()
  useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('guardRunningTerminalClose', () => {
  it('does not ask again about the remaining consented PTY after the sleep check', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.workspace = true
    let closed = false
    guardRunningTerminalClose({
      terminalTabId: 'tab-agent',
      worktreeId: WORKSPACE,
      consentedPtyId: 'pty-consented',
      onClose: () => {
        closed = true
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    useAppStore.setState({
      ptyIdsByTabId: { 'tab-agent': ['pty-consented'], 'tab-dev': ['pty-dev'] }
    })
    await vi.runAllTimersAsync()
    expect(shownPrompt()).toBeNull()
    expect(closed).toBe(true)
  })

  it('honors opt-out chosen during the probe even when the tab cannot sleep', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-dev')
    let closed = false
    guardRunningTerminalClose({
      terminalTabId: 'tab-dev',
      worktreeId: WORKSPACE,
      onClose: () => {
        closed = true
      }
    })
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/synthetic'),
        skipCloseTerminalWithRunningProcessConfirm: true
      }
    })
    await vi.runAllTimersAsync()
    expect(shownPrompt()).toBeNull()
    expect(closed).toBe(true)
  })

  it('offers sleeping the workspace only while no other tab runs work sleep would lose', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.ptyIds.add('pty-dev')

    closeAgentTab()
    await vi.runAllTimersAsync()
    expect(shownPrompt()).not.toBeNull()
    expect(shownPrompt()?.canSleepInstead).toBeUndefined()

    useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
    running.ptyIds.delete('pty-dev')
    closeAgentTab()
    await vi.runAllTimersAsync()
    expect(shownPrompt()?.canSleepInstead).toBe(true)
  })

  it('offers Sleep without waiting on a second scan of idle terminals', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.idleRescan = true

    closeAgentTab()
    await vi.runAllTimersAsync()

    expect(shownPrompt()?.canSleepInstead).toBe(true)
  })

  it('opens the prompt without Sleep when the workspace check does not answer in time', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.workspace = true

    closeAgentTab()
    await vi.runAllTimersAsync()

    expect(shownPrompt()).not.toBeNull()
    expect(shownPrompt()?.canSleepInstead).toBeUndefined()
  })

  it('closes without asking when "Don\'t ask again" is chosen while the check runs', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.workspace = true
    let closed = false

    closeAgentTab(() => {
      closed = true
    })
    await vi.advanceTimersByTimeAsync(0)
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/synthetic'),
        skipCloseTerminalWithRunningProcessConfirm: true
      }
    })
    await vi.runAllTimersAsync()

    expect(shownPrompt()).toBeNull()
    expect(closed).toBe(true)
  })

  it('finishes the close without asking when the tab closed while the check ran', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.workspace = true
    let closes = 0

    closeAgentTab(() => {
      closes += 1
    })
    await vi.advanceTimersByTimeAsync(0)
    useAppStore.setState({ ptyIdsByTabId: { 'tab-dev': ['pty-dev'] } })
    await vi.runAllTimersAsync()

    expect(shownPrompt()).toBeNull()
    expect(closes).toBe(1)
  })

  it('answers both closes of a tab closed twice with the one prompt', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    running.stall.workspace = true
    const settled: string[] = []
    const close = (name: string): void =>
      guardRunningTerminalClose({
        terminalTabId: 'tab-agent',
        worktreeId: WORKSPACE,
        onClose: () => settled.push(`${name} closed`),
        onCancel: () => settled.push(`${name} cancelled`)
      })

    close('first')
    await vi.advanceTimersByTimeAsync(500)
    close('second')
    await vi.advanceTimersByTimeAsync(500)
    useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
    await vi.runAllTimersAsync()

    expect(shownPrompt()).toBeNull()
    expect(settled).toEqual(['first cancelled', 'second cancelled'])

    settled.length = 0
    close('third')
    await vi.runAllTimersAsync()
    useRunningTerminalCloseConfirmStore.getState().confirmRunningTerminalClose()
    expect(settled).toEqual(['third closed'])
  })
})
