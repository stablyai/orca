// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ role: 'member' }))
vi.mock('@/store', () => ({
  useAppStore: <T,>(selector: (state: unknown) => T): T =>
    selector({
      orcaProfileAuthStatus: {
        state: 'connected',
        cloud: { userId: 'user_1', activeOrgId: 'org_a' },
        organizations: [{ orgId: 'org_a', role: store.role }]
      }
    })
}))

import { setCloudBotsAccessForFixtures, useCloudBotsTeamAdmin } from './use-cloud-bots-access'

describe('who may create cloud bots in the UI', () => {
  afterEach(() => {
    cleanup()
    act(() => setCloudBotsAccessForFixtures(null))
    store.role = 'member'
  })

  it('follows the active team role: owners and admins, not members', () => {
    expect(renderHook(() => useCloudBotsTeamAdmin()).result.current).toBe(false)
    store.role = 'Admin'
    expect(renderHook(() => useCloudBotsTeamAdmin()).result.current).toBe(true)
    store.role = 'owner'
    expect(renderHook(() => useCloudBotsTeamAdmin()).result.current).toBe(true)
  })

  it('fixtures pinning access read as an admin unless they pin a member', () => {
    act(() => setCloudBotsAccessForFixtures('create'))
    expect(renderHook(() => useCloudBotsTeamAdmin()).result.current).toBe(true)
    act(() => setCloudBotsAccessForFixtures('create', { admin: false }))
    expect(renderHook(() => useCloudBotsTeamAdmin()).result.current).toBe(false)
  })
})
