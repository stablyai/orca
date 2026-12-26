// @vitest-environment happy-dom
// A line typed between Start and the pane's own reconnect went nowhere while the pane looked ready.
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { WslHostStatus } from '../../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { useTerminalPaneRecoveryCallback } from '../../recovery/use-terminal-pane-recovery-callback'
import type { PtyTransportRecoveryState } from '../../pty-transport-types'
import type { TerminalPaneController } from '../../../controller/use-terminal-pane-controller'
import { TerminalPaneRecoveryPortals } from './TerminalPaneRecoveryPortals'

const ENV = 'wsl:Ubuntu'
const WORKTREE = 'app::/home/dev/app'

type Phase = PtyTransportRecoveryState['phase']
let onRecoveryState: (paneId: number, state: PtyTransportRecoveryState) => void

function pane(id: number) {
  const container = document.createElement('div')
  const state: PtyTransportRecoveryState = { phase: 'offline', epoch: 0, attempt: 0 }
  const settle = (phase: Phase): void => {
    state.phase = phase
    onRecoveryState(id, { ...state })
  }
  const transport = {
    getRuntimeEnvironmentId: () => ENV,
    getRecoveryState: () => state,
    retryRecovery: () => false,
    reopenAfterHostReturned: () => {
      settle('connecting')
      return true
    }
  }
  const shows = (): string =>
    container.querySelector('[data-terminal-wsl-host-starting]')
      ? 'starting'
      : container.querySelector('[data-terminal-wsl-host-stopped]')
        ? 'stopped'
        : 'nothing'
  return { id, container, settle, transport, shows }
}

function Panes({ panes }: { panes: ReturnType<typeof pane>[] }): React.JSX.Element {
  const [ptyRecoveryStatesByPaneId, setPtyRecoveryStatesByPaneId] = useState({})
  const [wslStartWaitingPaneIds, setWslStartWaitingPaneIds] = useState<ReadonlySet<number>>(
    new Set()
  )
  const paneProcess = {
    ptyRecoveryStatesByPaneId,
    setPtyRecoveryStatesByPaneId,
    wslStartWaitingPaneIds,
    setWslStartWaitingPaneIds
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the callback reads only the setters.
  const groups = { paneProcess } as unknown as Parameters<typeof useTerminalPaneRecoveryCallback>[0]
  const { onPtyRecoveryStateRef } = useTerminalPaneRecoveryCallback(groups)
  onRecoveryState = onPtyRecoveryStateRef.current
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: what the portals read of a pane and its transport.
  const controller = {
    ...paneProcess,
    worktreeId: WORKTREE,
    isVisible: true,
    isolatedPaneKey: null,
    paneTransportsRef: { current: new Map(panes.map(({ id, transport }) => [id, transport])) },
    setTerminalError: () => {},
    setTerminalErrorsByPaneId: () => {},
    managedPanes: panes,
    showSshReconnectOverlay: false
  } as unknown as TerminalPaneController
  return <TerminalPaneRecoveryPortals controller={controller} />
}

async function host(status: Pick<WslHostStatus, 'state' | 'startingForUser'>): Promise<void> {
  act(() =>
    useAppStore
      .getState()
      .applyWslHostStatus({ environmentId: ENV, distro: 'Ubuntu', detail: null, ...status })
  )
  if (status.state === 'distro-stopped') {
    // Only this card loads lazily: the starting one must be there at once.
    await act(async () => void (await import('../../recovery/wsl/WslHostStoppedCard')))
  }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner lookup reads only these.
  useAppStore.setState({
    repos: [{ id: 'app', path: '/home/dev/app', executionHostId: 'runtime:wsl%3AUbuntu' }],
    worktreesByRepo: { app: [{ id: WORKTREE, repoId: 'app', path: '/home/dev/app' }] }
  } as unknown as Partial<ReturnType<typeof useAppStore.getState>>)
})
afterEach(cleanup)

it("shows each pane as starting from a person's start until its own terminal takes keys", async () => {
  const [left, right] = [pane(1), pane(2)]
  render(<Panes panes={[left, right]} />)
  const shown = (): string[] => [left.shows(), right.shows()]
  await host({ state: 'distro-stopped' })
  expect(shown()).toEqual(['stopped', 'stopped'])
  await host({ state: 'connecting', startingForUser: true })
  expect(shown()).toEqual(['starting', 'starting'])
  await host({ state: 'ready' })
  expect(shown()).toEqual(['starting', 'starting'])
  act(() => left.settle('connected'))
  expect(shown()).toEqual(['nothing', 'starting'])
  // Its Reconnect button belongs to the user from here on.
  act(() => right.settle('backoff'))
  expect(shown()[1]).not.toBe('starting')
})

it.each([
  ['the start fails', { state: 'failed' }, 'nothing'],
  ['the distro stops again', { state: 'distro-stopped' }, 'stopped'],
  ['the start ends without an answer', { state: 'connecting' }, 'nothing']
] as const)('stops showing the start when %s', async (_, status, expected) => {
  const only = pane(1)
  render(<Panes panes={[only]} />)
  await host({ state: 'distro-stopped' })
  await host({ state: 'connecting', startingForUser: true })
  expect(only.shows()).toBe('starting')
  await host(status)
  expect(only.shows()).toBe(expected)
})

it('shows no start for a connect nobody asked for', async () => {
  const only = pane(1)
  render(<Panes panes={[only]} />)
  await host({ state: 'distro-stopped' })
  await host({ state: 'connecting' })
  await host({ state: 'ready' })
  expect(only.shows()).toBe('nothing')
})
