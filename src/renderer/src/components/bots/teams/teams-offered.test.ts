// @vitest-environment happy-dom
// Microsoft Teams is switched on account by account: everyone else must see nothing of it.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeBot } from '../../automations/automations-page-fixtures'
import { refreshBotTeams } from '@/lib/bot-teams-state'
import { useBotConnectorState } from '../connectors/bot-connectors'

const host = vi.hoisted(() => {
  const asked: string[] = []
  const offered: object = { ok: false, error: 'teams_off' }
  const refused: Promise<object> = Promise.resolve({ ok: false, error: 'teams_not_allowed' })
  return { offered, asked, refused }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    host.asked.push(method)
    if (method === 'bots.teams.state') {
      return host.refused
    }
    if (method !== 'bots.teams.offered') {
      throw new Error(method)
    }
    return host.offered
  }
}))

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const COMPANY = {
  companyId: '11111111-1111-4111-8111-111111111111',
  state: 'installed' as const,
  since: 1
}

async function offered(id: string, extra: Partial<Bot> = {}) {
  const bot: Bot = { ...makeBot(), id, ...extra }
  const { result } = renderHook(() => useBotConnectorState(bot))
  await act(async () => {
    await vi.waitFor(() => expect(host.asked).toContain('bots.linear.state'))
  })
  const teamsAsks = host.asked.filter((method) => method.startsWith('bots.teams.'))
  const { catalog, available, added } = result.current
  host.asked.length = 0
  // Past the time an answer is kept.
  vi.setSystemTime(Date.now() + 6 * 60_000)
  return {
    teamsAsks,
    listed: catalog.map((connector) => connector.id),
    addable: catalog.filter(available).map((connector) => connector.id),
    added: catalog.filter(added).map((connector) => connector.id)
  }
}

it('offers Teams only once the cloud lists it for this account', async () => {
  host.offered = { ok: false, error: 'teams_off' }
  const off = await offered('off')
  expect(off.listed).toEqual(['slack', 'discord', 'google', 'linear', 'github'])
  // One question for the computer, and none of any assistant.
  expect(off.teamsAsks).toEqual(['bots.teams.offered'])
  // Not known is not on.
  host.offered = { ok: false, error: 'cloud_unreachable' }
  expect((await offered('unread')).listed).not.toContain('teams')

  host.offered = { ok: true, value: undefined }
  const on = await offered('on')
  expect(on.listed).toEqual(['slack', 'teams', 'discord', 'google', 'linear', 'github'])
  expect(on.addable).toContain('teams')

  // The cloud refuses the account after all: an open list stops offering it.
  const open = renderHook(() => useBotConnectorState(makeBot()))
  const listed = () => open.result.current.catalog.map((connector) => connector.id)
  await act(() => vi.waitFor(() => expect(host.asked).toContain('bots.teams.offered')))
  expect(listed()).toContain('teams')
  // A refusal of the account before says nothing of the one signed in since.
  const { promise, resolve } = Promise.withResolvers<object>()
  const refused = host.refused
  host.refused = promise
  const late = refreshBotTeams({ hostId: 'local', id: 'late' })
  const status = useAppStore.getState().orcaProfileAuthStatus
  const cloud = { userId: 'someone-else' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account's id is read.
  const next = { orcaProfileAuthStatus: { ...status, cloud } } as unknown as AppState
  await act(async () => useAppStore.setState(next))
  await act(async () => {
    resolve(await refused)
    await late
  })
  expect(listed()).toContain('teams')
  host.refused = refused
  await act(() => refreshBotTeams(makeBot()))
  expect(listed()).not.toContain('teams')
  host.asked.length = 0
  vi.setSystemTime(Date.now() + 6 * 60_000)

  // Whoever signs in counts as the owner in Teams, so a teammate can't add it.
  const teammate = await offered('shared', {
    shareViewer: { accountId: 'ada', ownerName: 'Ada', teammates: [] }
  })
  expect(teammate.listed).not.toContain('teams')
  expect(teammate.teamsAsks).toEqual([])

  // Switched off again: a saved company stays listed, to be disconnected.
  host.offered = { ok: false, error: 'teams_off' }
  const saved = await offered('saved', { teamsCompanies: [COMPANY] })
  expect(saved.added).toContain('teams')
  expect(saved.addable).not.toContain('teams')
})
