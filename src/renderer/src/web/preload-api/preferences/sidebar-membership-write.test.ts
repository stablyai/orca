// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import type * as WebRuntimeCalls from '../../runtime/client/web-runtime-calls'
const { callRuntimeResult } = vi.hoisted(() => ({ callRuntimeResult: vi.fn() }))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeCalls>()),
  callRuntimeResult
}))

import { createWebUiApi } from './web-ui-api'

afterEach(() => {
  callRuntimeResult.mockReset()
  window.localStorage.clear()
})

it('preserves a newer browser placement when a stale preference snapshot is saved', async () => {
  callRuntimeResult.mockResolvedValue({ ui: {} })
  const ui = createWebUiApi()
  const entries = [{ hostId: 'runtime:build', repoId: 'api', groupId: null, order: 7 }] as const
  await ui.saveSidebarMemberships!({ expected: [], entries: [...entries] })
  await ui.set({ projectGroupMembershipOverrides: [], uiZoomLevel: 2 })
  expect((await createWebUiApi().get()).projectGroupMembershipOverrides).toEqual(entries)
})
