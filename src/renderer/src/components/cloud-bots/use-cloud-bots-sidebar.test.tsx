// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/store', () => ({
  useAppStore: <T,>(selector: (state: unknown) => T): T =>
    selector({ orcaProfileAuthStatus: { cloud: { userId: 'user_1', activeOrgId: 'org_a' } } })
}))
const call = vi.hoisted(() => vi.fn())
vi.mock('./cloud-bots-call', () => ({ cloudBotsCall: call }))

import { setCloudBotsAccessForFixtures } from './use-cloud-bots-access'
import { useCloudBotsSidebar } from './use-cloud-bots-sidebar'

const BOT = {
  botId: 'cb_00000000000000000000000a',
  name: 'Docs bot',
  state: 'enabled',
  activePolicyRev: 1,
  createdByUserId: 'user_1',
  createdAt: 1,
  updatedAt: 1,
  me: { capabilities: ['ask'] }
}

describe('the Bots section’s cloud reads', () => {
  afterEach(() => {
    cleanup()
    call.mockReset()
    act(() => setCloudBotsAccessForFixtures(null))
  })

  it('reads nothing and shows nothing with cloud bots off', () => {
    act(() => setCloudBotsAccessForFixtures('off'))
    const { result } = renderHook(() => useCloudBotsSidebar(true))
    expect(result.current.state).toBe('off')
    expect(call).not.toHaveBeenCalled()
  })

  it('lists the bots even when Needs you and runs fail', async () => {
    act(() => setCloudBotsAccessForFixtures('read'))
    call.mockImplementation(async (op: string) =>
      op === 'listBots'
        ? { ok: true, value: { bots: [BOT] } }
        : { ok: false, error: { code: 'unreachable', status: null } }
    )
    const { result } = renderHook(() => useCloudBotsSidebar(true))
    await waitFor(() => expect(result.current.state).toBe('ready'))
    expect(result.current).toMatchObject({ needsYou: 0, rows: [{ name: 'Docs bot', needsYou: 0 }] })
  })

  it('folded, reads only Needs you for the header dot', async () => {
    act(() => setCloudBotsAccessForFixtures('create'))
    call.mockResolvedValue({ ok: true, value: { items: [] } })
    const { result } = renderHook(() => useCloudBotsSidebar(false))
    await waitFor(() => expect(result.current).toEqual({ state: 'folded', needsYou: 0 }))
    expect(call.mock.calls.map(([op]) => op)).toEqual(['needsYou'])
  })

  it('says the list failed when the bots can’t be read', async () => {
    act(() => setCloudBotsAccessForFixtures('create'))
    call.mockResolvedValue({ ok: false, error: { code: 'unreachable', status: null } })
    const { result } = renderHook(() => useCloudBotsSidebar(true))
    await waitFor(() => expect(result.current.state).toBe('error'))
  })
})
