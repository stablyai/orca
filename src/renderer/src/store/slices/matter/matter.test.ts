import { beforeEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand/vanilla'
import type { AppState } from '../../types'
import { createMatterSlice } from './matter'
import type * as matterClient from '@/runtime/matter/runtime-matter-client'

const pending: {
  resolve: (value: Awaited<ReturnType<typeof matterClient.matterStatus>>) => void
  reject: (error: Error) => void
}[] = []

vi.mock('@/runtime/matter/runtime-matter-client', () => ({
  matterStatus: () =>
    new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    })
}))

function createSlice() {
  return createStore<AppState>()(
    (set, get, store) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the matter slice reads only settings and its own fields.
      ({
        settings: { matterBaseUrl: 'http://matter.local:3211' },
        ...createMatterSlice(set, get, store)
      }) as unknown as AppState
  )
}

beforeEach(() => {
  pending.length = 0
})

it('drops a stale connected status after disconnect so it cannot flip the source back on', async () => {
  const store = createSlice()
  const stale = store.getState().checkMatterConnection('local#0', true)
  store.getState().invalidateMatterStatus()
  pending[0].resolve({
    connected: true,
    baseUrl: 'http://matter.local:3211',
    workspaceId: 'WS-1',
    workspaceName: 'Matter',
    viewer: { id: 'u1', name: 'Ada' }
  })
  await stale
  expect(store.getState().matterStatus.connected).toBe(false)
  expect(store.getState().matterStatusChecked).toBe(false)
  expect(store.getState().matterStatusContextKey).toBeNull()
})

it('keeps only the newest status response when two checks overlap', async () => {
  const store = createSlice()
  const first = store.getState().checkMatterConnection('local#0', true)
  const second = store.getState().checkMatterConnection('local#0', true)
  pending[1].resolve({
    connected: true,
    baseUrl: 'http://matter.local:3211',
    workspaceId: 'WS-2',
    workspaceName: 'New',
    viewer: { id: 'u1', name: 'Ada' }
  })
  await second
  pending[0].resolve({
    connected: true,
    baseUrl: 'http://matter.local:3211',
    workspaceId: 'WS-1',
    workspaceName: 'Old',
    viewer: { id: 'u1', name: 'Ada' }
  })
  await first
  expect(store.getState().matterStatus.workspaceId).toBe('WS-2')
})
