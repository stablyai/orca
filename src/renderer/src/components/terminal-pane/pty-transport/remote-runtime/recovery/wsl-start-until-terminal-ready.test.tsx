// @vitest-environment happy-dom
// A line typed between Start and the pane's own reconnect went nowhere while the pane looked ready.
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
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

function Panes({
  panes,
  isPaneInView = true
}: {
  panes: ReturnType<typeof pane>[]
  isPaneInView?: boolean
}): React.JSX.Element {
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
    isPaneInView: () => isPaneInView,
    isolatedPaneKey: null,
    paneTransportsRef: { current: new Map(panes.map(({ id, transport }) => [id, transport])) },
    setTerminalError: () => {},
    setTerminalErrorsByPaneId: () => {},
    managedPanes: panes,
    showSshReconnectOverlay: false
  } as unknown as TerminalPaneController
  return <TerminalPaneRecoveryPortals controller={controller} />
}

async function host(
  status: Pick<
    WslHostStatus,
    'state' | 'startingForUser' | 'startFailedForUser' | 'leftoverServerFiles'
  >
): Promise<void> {
  act(() =>
    useAppStore
      .getState()
      .applyWslHostStatus({ environmentId: ENV, distro: 'Ubuntu', detail: null, ...status })
  )
  if (status.state === 'distro-stopped' || status.startFailedForUser) {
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

it('offers Start in every pane from a failed start on, until the host is ready after all', async () => {
  const [left, right] = [pane(1), pane(2)]
  render(<Panes panes={[left, right]} />)
  const shown = (): string[] => [left.shows(), right.shows()]
  await host({ state: 'distro-stopped' })
  await host({ state: 'connecting', startingForUser: true })
  for (const state of ['failed', 'reconnecting', 'distro-stopped'] as const) {
    await host({ state, startFailedForUser: true })
    expect(shown()).toEqual(['stopped', 'stopped'])
    expect(right.container.querySelector('button')?.textContent).toBe('Start')
  }
  await host({ state: 'ready' })
  act(() => [left, right].forEach((one) => one.settle('connected')))
  expect(shown()).toEqual(['nothing', 'nothing'])
})

it('reopens every pane that was opened only after a failed start', async () => {
  const [left, right] = [pane(1), pane(2)]
  await host({ state: 'failed', startFailedForUser: true })
  render(<Panes panes={[left, right]} />)
  const shown = (): string[] => [left.shows(), right.shows()]
  await act(async () => {})
  expect(shown()).toEqual(['stopped', 'stopped'])
  await host({ state: 'connecting', startingForUser: true })
  await host({ state: 'ready' })
  // "starting" here means that the pane's own reconnect runs.
  expect(shown()).toEqual(['starting', 'starting'])
})

it.each([
  ['leaves the failure to the card it was started from', { fromPaneCard: true }, true, {}, 0],
  ['tells the failure when that card is out of view', { fromPaneCard: true }, false, {}, 1],
  ['tells the failure of a start from elsewhere', {}, true, {}, 1],
  [
    'offers to set old server files aside',
    { fromPaneCard: true },
    true,
    { leftoverServerFiles: true },
    1
  ]
] as const)('%s', async (_, from, isPaneInView, extra, notices) => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('')
  vi.stubGlobal('api', {
    runtimeEnvironments: { connect: () => Promise.reject(new Error('gone')) }
  })
  render(<Panes panes={[pane(1)]} isPaneInView={isPaneInView} />)
  await host({ state: 'failed', startFailedForUser: true, ...extra })
  await act(async () => void (await startWslHostAndReloadProjects(ENV, from)))
  expect(error).toHaveBeenCalledTimes(notices)
  error.mockRestore()
  vi.unstubAllGlobals()
})
