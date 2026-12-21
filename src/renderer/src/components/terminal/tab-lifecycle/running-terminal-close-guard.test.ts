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
  /** When set, probes wait for it, as with a slow remote host. */
  const hold: { probe: Promise<void> | null } = { probe: null }
  return { ptyIds, hold }
})

vi.mock('./pty-running-work-probe', () => ({
  probePtyRunningWork: async (ptyIds: readonly string[]) => {
    await running.hold.probe
    return ptyIds.map((ptyId) => ({
      ptyId,
      verdict: running.ptyIds.has(ptyId) ? 'live' : 'exited',
      timedOut: false,
      remote: false
    }))
  }
}))

vi.mock('./terminal-close-copy-kind', () => ({
  resolveBusyPtyCloseSubject: () => ({ copyKind: 'agent' })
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

function shownPrompt() {
  return useRunningTerminalCloseConfirmStore.getState().runningTerminalCloseConfirm
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  running.hold.probe = null
  running.ptyIds.clear()
  useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('guardRunningTerminalClose', () => {
  it('honors opt-out chosen during the probe', async () => {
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

  it('answers both closes of a tab closed twice with the one prompt', async () => {
    seedWorkspace()
    running.ptyIds.add('pty-agent')
    const probe = Promise.withResolvers<void>()
    running.hold.probe = probe.promise
    const settled: string[] = []
    const close = (name: string): void =>
      guardRunningTerminalClose({
        terminalTabId: 'tab-agent',
        worktreeId: WORKSPACE,
        onClose: () => settled.push(`${name} closed`),
        onCancel: () => settled.push(`${name} cancelled`)
      })

    close('first')
    close('second')
    probe.resolve()
    await vi.runAllTimersAsync()
    expect(shownPrompt()).not.toBeNull()
    useRunningTerminalCloseConfirmStore.getState().dismissRunningTerminalClose()
    await vi.runAllTimersAsync()

    expect(shownPrompt()).toBeNull()
    expect(settled).toEqual(['first cancelled', 'second cancelled'])

    settled.length = 0
    running.hold.probe = null
    close('third')
    await vi.runAllTimersAsync()
    useRunningTerminalCloseConfirmStore.getState().confirmRunningTerminalClose()
    expect(settled).toEqual(['third closed'])
  })
})
