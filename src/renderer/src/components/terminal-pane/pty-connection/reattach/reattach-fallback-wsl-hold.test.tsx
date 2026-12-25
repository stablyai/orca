// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAgentStatusStartupSnapshot } from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { WslDistroStoppedHoldCard } from '../../session-restore/wsl-distro/WslDistroStoppedHoldCard'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { FreshSpawnOptions } from '../startup/fresh-spawn-types'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'

const LEAF_ID = '4d0c7a52-6b1e-4c39-9f28-0e5a7d3b8c16'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)

/** A restored pane whose saved terminal is gone; main holds its fresh start only while `qarun` is stopped. */
function reattachGonePane(worktreeId: string, qarun: 'stopped' | 'running' = 'stopped') {
  const starts: ('held' | 'started')[] = []
  const transport = {
    getPtyId: () => null,
    connect: async ({ callbacks }: { callbacks: { onError(message: string): void } }) =>
      callbacks.onError('terminal_pane_not_live')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a reattach that finds no terminal reads.
  const session = {
    cacheKey: PANE_KEY,
    disposed: false,
    transport,
    transportStreamGeneration: 1,
    waitTeardowns: [],
    cols: 80,
    rows: 24,
    deps: {
      worktreeId,
      tabId: 'tab-1',
      isVisibleRef: { current: true },
      paneTransportsRef: { current: new Map([[1, transport]]) }
    },
    pane: { id: 1, leafId: LEAF_ID, terminal: { options: {} } },
    buildColdRestoreAgentResumeStartup: () => null,
    shouldDeclareHiddenAtSpawn: () => false,
    beginReattachLiveDataDeferral: () => {},
    finishReattachLiveDataDeferral: () => {},
    reportError: (message: string) => {
      throw new Error(message)
    },
    captureTransportOutputCallbacks: (onError: (message: string) => void) => ({
      generation: 1,
      launchContext: {},
      callbacks: { onError }
    }),
    startFreshColdRestoreAgentResume: async (_startup: null, options: FreshSpawnOptions) => {
      const held =
        qarun === 'stopped' &&
        options.onPassiveWslHold?.('terminal_held_wsl_distro_stopped:qarun') === true
      starts.push(held ? 'held' : 'started')
      return held ? null : 'pty-new'
    }
  } as unknown as ConnectPanePtySession
  startDeferredSessionReattach(session, 'pty-gone')
  return starts
}

beforeEach(() => {
  registerAgentStatusStartupSnapshot().settle()
  vi.stubGlobal('api', {
    pty: {
      declarePendingPaneSerializer: async () => 1,
      clearPendingPaneSerializer: async () => {}
    }
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each<[string, (start: HTMLElement) => Promise<void>]>([
  ['click', (start) => userEvent.click(start)],
  [
    'key press',
    async (start) => {
      start.focus()
      await userEvent.keyboard('{Enter}')
    }
  ]
])('holds a pane whose terminal is gone until the first %s on Start', async (_act, act) => {
  render(<WslDistroStoppedHoldCard tabId="tab-1" leafId={LEAF_ID} />)
  const starts = reattachGonePane('repo::/restored')
  const start = await screen.findByRole('button', { name: 'Start' })
  expect(starts).toEqual(['held'])

  await act(start)
  await vi.waitFor(() => expect(starts).toEqual(['held', 'started']))
  expect(screen.queryByRole('button', { name: 'Start' })).toBeNull()
})

it('starts it at once while its distro runs', async () => {
  const starts = reattachGonePane('repo::/running', 'running')
  await vi.waitFor(() => expect(starts).toEqual(['started']))
})

it('starts it at once when the user just opened its workspace', async () => {
  noteUserWorkspaceSwitch('repo::/opened')
  const starts = reattachGonePane('repo::/opened')
  await vi.waitFor(() => expect(starts).toEqual(['started']))
})
