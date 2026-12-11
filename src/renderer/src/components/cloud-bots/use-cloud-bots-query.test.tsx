// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  state: { orcaProfileAuthStatus: { cloud: { userId: 'user_1', activeOrgId: 'org_a' } } },
  listeners: new Set<() => void>()
}))

vi.mock('@/store', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useAppStore: <T,>(selector: (state: typeof store.state) => T): T =>
      useSyncExternalStore(
        (listener: () => void) => {
          store.listeners.add(listener)
          return () => store.listeners.delete(listener)
        },
        () => selector(store.state)
      )
  }
})

const call = vi.hoisted(() => vi.fn())
vi.mock('./cloud-bots-call', () => ({ cloudBotsCall: call }))

import { useCloudBotsQuery } from './use-cloud-bots-query'

function switchTeam(orgId: string): void {
  store.state = { orcaProfileAuthStatus: { cloud: { userId: 'user_1', activeOrgId: orgId } } }
  store.listeners.forEach((listener) => listener())
}

describe('cloud bots queries across a team switch', () => {
  afterEach(() => {
    cleanup()
    call.mockReset()
    switchTeam('org_a')
  })

  it('never shows the last team’s answer, even when the new team’s read fails', async () => {
    call.mockResolvedValueOnce({ ok: true, value: { items: [{ title: 'team A item' }] } })
    const { result } = renderHook(() => useCloudBotsQuery('needsYou', {}))
    await waitFor(() => expect(result.current.state).toBe('ready'))

    call.mockResolvedValueOnce({ ok: false, error: { code: 'unreachable', status: null } })
    act(() => switchTeam('org_b'))
    expect(result.current.state).toBe('loading')
    await waitFor(() => expect(result.current.state).toBe('error'))
    expect(call).toHaveBeenCalledTimes(2)
  })
})
