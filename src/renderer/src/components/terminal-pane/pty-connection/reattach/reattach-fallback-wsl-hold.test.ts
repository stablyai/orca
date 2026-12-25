import { beforeEach, expect, it, vi } from 'vitest'
import { registerAgentStatusStartupSnapshot } from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import {
  startHeldPanesForWslDistro,
  wslDistroStoppedHoldStore
} from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { FreshSpawnOptions } from '../startup/fresh-spawn-types'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'

const LEAF_ID = '4d0c7a52-6b1e-4c39-9f28-0e5a7d3b8c16'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)

/** A restored pane whose saved terminal is gone; its fresh start meets main's hold of `qarun`. */
function reattachGonePane(worktreeId: string) {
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
      const held = options.onPassiveWslHold?.('terminal_held_wsl_distro_stopped:qarun') === true
      starts.push(held ? 'held' : 'started')
      return held ? null : 'pty-new'
    }
  } as unknown as ConnectPanePtySession
  startDeferredSessionReattach(session, 'pty-gone')
  return starts
}

beforeEach(() => {
  registerAgentStatusStartupSnapshot().settle()
  vi.stubGlobal('window', {
    api: {
      pty: {
        declarePendingPaneSerializer: async () => 1,
        clearPendingPaneSerializer: async () => {}
      }
    }
  })
  return () => vi.unstubAllGlobals()
})

it('holds a restored pane whose terminal is gone until Start, never booting its distro', async () => {
  const starts = reattachGonePane('repo::/restored')
  await vi.waitFor(() => expect(starts).toEqual(['held']))
  expect(wslDistroStoppedHoldStore.getState().panes[PANE_KEY]?.distro).toBe('qarun')

  startHeldPanesForWslDistro('qarun')
  await vi.waitFor(() => expect(starts).toEqual(['held', 'started']))
})

it('starts it at once when the user just opened its workspace', async () => {
  noteUserWorkspaceSwitch('repo::/opened')
  const starts = reattachGonePane('repo::/opened')
  await vi.waitFor(() => expect(starts).toEqual(['started']))
})
