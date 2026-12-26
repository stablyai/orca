import { afterEach, expect, it, vi } from 'vitest'
import { wslBridgeOfflineMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { WSL_MOVE_IN_PROGRESS_MESSAGE } from '#shared/wsl-move/wsl-move-in-progress-message'
import type { DeferredSessionReattachConnectSession } from './deferred-session-reattach-connect-session'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'
import { bindHandleReattachResult } from './reattach-result-handler'

const WT = 'repo::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
const LEAF = '1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'
const SAVED = `${WT}@@saved`

afterEach(() => vi.unstubAllGlobals())

async function reattachRefusedWith(message: string, runtimeEnvironmentId: string | null = null) {
  vi.stubGlobal('window', {
    api: {
      pty: {
        declarePendingPaneSerializer: async () => 1,
        clearPendingPaneSerializer: async () => {},
        readNewerDaemonHeldScreen: async (sessionId: string) =>
          sessionId === SAVED ? { scrollback: 'saved text', cols: 80, rows: 24 } : null
      }
    }
  })
  const pane = { id: 1, leafId: LEAF, terminal: { cols: 80, rows: 24 } }
  const bindings: Record<string, string> = { [LEAF]: SAVED }
  const errors: string[] = []
  const painted: string[] = []
  let fresh = 0
  let settle = (): void => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })
  const transport = {
    getPtyId: () => null,
    connect: async ({ callbacks }: { callbacks: { onError: (text: string) => void } }) =>
      callbacks.onError(message)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused reattach reads only these fields.
  const session = {
    cacheKey: `tab:${LEAF}`,
    runtimeEnvironmentId,
    disposed: false,
    transportStreamGeneration: 1,
    waitTeardowns: [],
    pane,
    transport,
    deps: {
      tabId: 'tab',
      worktreeId: WT,
      isVisibleRef: { current: true },
      paneTransportsRef: { current: new Map([[1, transport]]) },
      clearTabPtyId: () => {}
    },
    buildColdRestoreAgentResumeStartup: () => null,
    getSleepingRecordForPane: () => null,
    captureTransportOutputCallbacks: (onError: (text: string) => void) => ({
      generation: 1,
      callbacks: { onError }
    }),
    reattachDeferral: { begin: () => {}, finish: () => {} },
    shouldDeclareHiddenAtSpawn: () => false,
    settlePaneAttachAttempt: () => {
      if (runtimeEnvironmentId) {
        settle()
      }
    },
    writeReplayData: (data: string) => {
      painted.push(data)
      settle()
    },
    mergeStartupEnvWithPaneIdentity: () => ({}),
    reportError: (text: string) => errors.push(text),
    clearExitedPanePtyLayoutBinding: () => delete bindings[LEAF],
    startFreshColdRestoreAgentResume: async () => {
      fresh += 1
      settle()
      return null
    }
  } as unknown as DeferredSessionReattachConnectSession &
    Parameters<typeof bindHandleReattachResult>[0]
  bindHandleReattachResult(session)
  startDeferredSessionReattach(session, SAVED)
  await settled
  expect(errors).toEqual([message])
  return { bindings, fresh, painted }
}

it.each([
  ['offline', wslBridgeOfflineMessage('Ubuntu', false, true)],
  ['moving to its host', WSL_MOVE_IN_PROGRESS_MESSAGE]
])("keeps and shows a terminal's saved text while its WSL project is %s", async (_, message) => {
  expect(await reattachRefusedWith(message)).toEqual({
    bindings: { [LEAF]: SAVED },
    fresh: 0,
    painted: ['saved text']
  })
})

it('reads no history here for a terminal of a paired host', async () => {
  expect(await reattachRefusedWith(wslBridgeOfflineMessage('Ubuntu'), 'env')).toEqual({
    bindings: { [LEAF]: SAVED },
    fresh: 0,
    painted: []
  })
})
