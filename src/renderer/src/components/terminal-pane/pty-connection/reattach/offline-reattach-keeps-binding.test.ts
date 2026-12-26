import { afterEach, expect, it, vi } from 'vitest'
import { wslBridgeOfflineMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { DeferredSessionReattachConnectSession } from './deferred-session-reattach-connect-session'
import { startDeferredSessionReattach } from './deferred-session-reattach-connect'
import { bindHandleReattachResult } from './reattach-result-handler'

const WT = 'repo::\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
const LEAF = '1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'
const SAVED = `${WT}@@saved`

afterEach(() => vi.unstubAllGlobals())

async function reattachRefusedWith(message: string) {
  vi.stubGlobal('window', {
    api: {
      pty: {
        declarePendingPaneSerializer: async () => 1,
        clearPendingPaneSerializer: async () => {}
      }
    }
  })
  const pane = { id: 1, leafId: LEAF, terminal: { cols: 80, rows: 24 } }
  const bindings: Record<string, string> = { [LEAF]: SAVED }
  const errors: string[] = []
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
    runtimeEnvironmentId: 'env',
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
    settlePaneAttachAttempt: () => settle(),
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
  return { bindings, fresh }
}

it("keeps the way to a terminal's saved text when its WSL project is offline", async () => {
  expect(await reattachRefusedWith(wslBridgeOfflineMessage('Ubuntu', false, true))).toEqual({
    bindings: { [LEAF]: SAVED },
    fresh: 0
  })
})
