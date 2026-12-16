// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTestStore } from '../../testing/app-store-test-fixture'

const originalApi = window.api

function stubAnalyze(impl: () => Promise<never> | Promise<{ ok: false }>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies the field the slice calls.
  window.api = {
    ...originalApi,
    workspaceSpace: { ...originalApi?.workspaceSpace, analyze: vi.fn(impl) }
  } as typeof window.api
}

describe('workspace space scan failure', () => {
  afterEach(() => {
    window.api = originalApi
  })

  it('stores the scan reason without Electron’s invoke wrapper', async () => {
    stubAnalyze(() =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'workspaceSpace:analyze': Error: EACCES: permission denied, scandir '/root'"
        )
      )
    )

    const store = createTestStore()
    await expect(store.getState().refreshWorkspaceSpace()).rejects.toThrow()

    expect(store.getState().workspaceSpaceScanError).toBe(
      "EACCES: permission denied, scandir '/root'"
    )
  })

  it('keeps a cancelled scan quiet', async () => {
    stubAnalyze(() => Promise.resolve({ ok: false }))

    const store = createTestStore()
    await expect(store.getState().refreshWorkspaceSpace()).rejects.toThrow()

    expect(store.getState().workspaceSpaceScanError).toBeNull()
  })
})
