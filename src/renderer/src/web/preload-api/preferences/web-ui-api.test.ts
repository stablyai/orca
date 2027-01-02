// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const callRuntimeResult = vi.hoisted(() => vi.fn())

vi.mock('../../runtime/client/web-runtime-calls', () => ({ callRuntimeResult }))
vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'host', createdAt: 1 })
}))

import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { createWebUiApi } from './web-ui-api'

// Regression: paired web setWithAck must isolate hideFolderRootWorkspaces and settle cleanly against
// older hosts whose strict UiUpdate rejects unknown keys, without blocking subsequent writes.
describe('createWebUiApi older-host hideFolderRootWorkspaces compatibility', () => {
  beforeEach(() => {
    localStorage.clear()
    callRuntimeResult.mockReset()
  })

  it('isolates hideFolderRootWorkspaces, absorbs invalid_argument rejections, and re-enables sync after host upgrade', async () => {
    let hostSupportsFolderRoot = false
    callRuntimeResult.mockImplementation(async (method: string, payload: unknown) => {
      if (method === 'ui.set') {
        if (
          !hostSupportsFolderRoot &&
          typeof payload === 'object' &&
          payload !== null &&
          'hideFolderRootWorkspaces' in payload
        ) {
          throw new RuntimeRpcCallError({
            id: '1',
            ok: false,
            error: { code: 'invalid_argument', message: 'Unrecognized key' }
          })
        }
        return { ui: payload }
      }
      return { ui: hostSupportsFolderRoot ? { hideFolderRootWorkspaces: false } : {} }
    })

    const api = createWebUiApi()
    await expect(
      api.setWithAck?.({ sidebarWidth: 300, hideFolderRootWorkspaces: true })
    ).resolves.toBeUndefined()

    expect(callRuntimeResult.mock.calls.map(([, payload]) => payload)).toEqual([
      { sidebarWidth: 300 },
      { hideFolderRootWorkspaces: true }
    ])

    callRuntimeResult.mockClear()
    await expect(api.setWithAck?.({ hideFolderRootWorkspaces: false })).resolves.toBeUndefined()
    expect(callRuntimeResult).not.toHaveBeenCalled()

    hostSupportsFolderRoot = true
    await api.get()
    callRuntimeResult.mockClear()
    await expect(api.setWithAck?.({ hideFolderRootWorkspaces: true })).resolves.toBeUndefined()
    expect(callRuntimeResult).toHaveBeenCalledWith(
      'ui.set',
      { hideFolderRootWorkspaces: true },
      15_000
    )
  })
})
