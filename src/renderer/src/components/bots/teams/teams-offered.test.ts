// @vitest-environment happy-dom
// Microsoft Teams is switched on account by account: everyone else must see nothing of it.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeBot } from '../../automations/automations-page-fixtures'
import {
  nextTeamsQuestion,
  noteTeamsRefusal,
  readTeamsOffer,
  refreshBotTeams,
  useTeamsOffer
} from '@/lib/bots/connectors/bot-teams-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import { setConnectorTrip, tripOf } from '@/lib/bots/connectors/connector-connect-store'
import { connectorTripErrorMessage } from '../connectors/connector-trip-copy'
import { useBotConnectorState } from '../connectors/bot-connectors'
import { closeAccountLink, openAccountLink, useAccountLink } from '../connectors/account-link-open'

const host = vi.hoisted(() => {
  const asked: string[] = []
  const offered: object = { ok: false, error: 'teams_off' }
  const state: Promise<object> = Promise.resolve({ ok: false, error: 'teams_not_allowed' })
  return { offered, asked, state }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    host.asked.push(method)
    if (method === 'bots.teams.state') {
      return host.state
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
  const refused = host.state
  host.state = promise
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
  host.state = refused
  await act(() => refreshBotTeams(makeBot()))
  expect(listed()).not.toContain('teams')
  host.asked.length = 0
  vi.setSystemTime(Date.now() + 6 * 60_000)

  // A teammate can add it only on a cloud that takes their setup.
  const shared = { shareViewer: { accountId: 'bo', ownerName: 'Ada', teammates: [] } }
  host.offered = { ok: true, value: { ownerSetsUp: true } }
  expect((await offered('shared', shared)).listed).not.toContain('teams')
  host.offered = { ok: true, value: {} }
  expect((await offered('shared', shared)).addable).toContain('teams')

  // Switched off again: a saved company stays listed, to be disconnected.
  host.offered = { ok: false, error: 'teams_off' }
  const saved = await offered('saved', { teamsCompanies: [COMPANY] })
  expect(saved.added).toContain('teams')
  expect(saved.addable).not.toContain('teams')
})

it('shows a link from Teams only to an account that surely has Teams', async () => {
  const { result } = renderHook(() => useAccountLink())
  const press = (pressed: string) => act(() => openAccountLink('teams', pressed))
  host.offered = { ok: false, error: 'teams_off' }
  await press('off')
  expect(result.current).toBeNull()
  vi.setSystemTime(Date.now() + 6 * 60_000)

  host.offered = { ok: false, error: 'signed_out' }
  await press('signed out')
  expect(result.current).toBeNull()
  host.offered = { ok: true, value: undefined }
  await press('again')
  expect(result.current).toMatchObject({ pressed: 'again' })
  // It was confirmed for this account only.
  const { orcaProfileAuthStatus: status } = useAppStore.getState()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account's id is read.
  const next = {
    orcaProfileAuthStatus: { ...status, cloud: { userId: 'other' } }
  } as unknown as AppState
  await act(async () => useAppStore.setState(next))
  expect(result.current).toBeNull()
  await act(async () => useAppStore.setState({ orcaProfileAuthStatus: status }))
  expect(result.current).toBeNull()
  // Nor does it open for an account that signed in while it was asked.
  const answer = Promise.withResolvers<object>()
  host.offered = answer.promise
  vi.setSystemTime(Date.now() + 6 * 60_000)
  const pending = press('of the account before')
  await act(async () => useAppStore.setState(next))
  await act(async () => answer.resolve({ ok: true, value: undefined }))
  await pending
  expect(result.current).toBeNull()
  // Of two links the one pressed last opens, whichever is answered first.
  host.offered = { ok: true, value: undefined }
  await act(() => readTeamsOffer('local'))
  const slow = Promise.withResolvers<object>()
  host.offered = slow.promise
  vi.setSystemTime(Date.now() + 6 * 60_000)
  const older = openAccountLink('teams', 'older')
  host.state = Promise.resolve({ ok: true, value: { companies: [] } })
  await act(() => refreshBotTeams({ hostId: 'local', id: 'newer' }))
  await press('newer')
  await act(async () => slow.resolve({ ok: true, value: undefined }))
  await older
  expect(result.current).toMatchObject({ pressed: 'newer' })
  act(() => closeAccountLink())
  // Nothing waits behind an open setup.
  const setup = renderHook(() => useConnectorSetupOpen('teams', true))
  await press('behind')
  setup.unmount()
  expect(result.current).toBeNull()
})

it('opens a link from Slack whatever else is open, unasked and signed out too', async () => {
  const { orcaProfileAuthStatus: status } = useAppStore.getState()
  const signIn = (userId: string | null) =>
    act(async () =>
      Reflect.apply(useAppStore.setState, null, [
        { orcaProfileAuthStatus: { ...status, cloud: userId ? { userId } : undefined } }
      ])
    )
  const { result } = renderHook(() => useAccountLink())
  const setup = renderHook(() => useConnectorSetupOpen('github', true))
  host.asked.length = 0
  await signIn(null)
  await act(() => openAccountLink('slack', 'mine'))
  expect(result.current).toMatchObject({ pressed: 'mine', account: null })
  expect(host.asked).toEqual([])
  setup.unmount()
  // It is for the first account that signs in, and for no other after it.
  await signIn('maya')
  expect(result.current).toMatchObject({ pressed: 'mine', account: 'maya' })
  await signIn('ben')
  expect(result.current).toBeNull()
  await act(async () => useAppStore.setState({ orcaProfileAuthStatus: status }))
})

it('leaves a sign-in waiting in the browser alone, and a closed one closed', async () => {
  const { result } = renderHook(() => useAccountLink())
  const press = (pressed: string) => act(() => openAccountLink('teams', pressed))
  const trip = tripOf('local', 'teams')
  host.offered = { ok: true, value: undefined }
  await press('mine')
  act(() => setConnectorTrip(trip, { status: 'waiting' }))
  await press('somebody else’s')
  expect(result.current).toMatchObject({ pressed: 'mine' })
  expect(trip.view.status).toBe('waiting')
  // Once it failed, the new link it told them to get is taken.
  act(() => setConnectorTrip(trip, { status: 'failed', error: 'expired' }))
  await press('new')
  expect(result.current).toMatchObject({ pressed: 'new' })

  const answer = Promise.withResolvers<object>()
  host.offered = answer.promise
  vi.setSystemTime(Date.now() + 6 * 60_000)
  const late = press('late')
  act(() => closeAccountLink())
  await act(async () => answer.resolve({ ok: true, value: undefined }))
  await late
  expect(result.current).toBeNull()
  // A refused start is never explained with setup's words about a token.
  expect(connectorTripErrorMessage('slack', 'invalid_request', null)).not.toMatch(/token|xoxe/)
})

it('lets the later question decide when two answers about Teams cross', async () => {
  const signIn = nextTeamsQuestion()
  const on = { ok: true, value: undefined }
  const off = { ok: false, error: 'teams_off' }
  const ready = { ok: true, value: { companies: [] } }
  const held = () => Promise.withResolvers<object>()
  const bot = { hostId: 'local', id: 'cross' } as const
  const { result } = renderHook(() => useTeamsOffer('local', false))
  const offer = async (answer: object) => {
    host.offered = answer
    vi.setSystemTime(Date.now() + 6 * 60_000)
    await readTeamsOffer('local')
  }
  await act(() => offer(on))
  // A sign-in's refusal counts from its start.
  act(() => noteTeamsRefusal('local', 'teams_off', signIn))
  expect(result.current.status).toBe('on')
  // An older refusal lands after a newer yes, of either call.
  const older = held()
  host.state = older.promise
  const first = refreshBotTeams(bot)
  await act(() => offer(on))
  await act(async () => {
    older.resolve(off)
    await first
  })
  expect(result.current.status).toBe('on')
  // A yes to a later question outlives an older one about the offer that nobody could answer.
  const unread = held()
  host.offered = unread.promise
  vi.setSystemTime(Date.now() + 6 * 60_000)
  const oldest = readTeamsOffer('local')
  host.state = Promise.resolve(ready)
  await act(() => refreshBotTeams(bot))
  await act(async () => {
    unread.resolve({ ok: false, error: 'cloud_unreachable' })
    await oldest
  })
  expect(result.current.status).toBe('on')
  // An older yes lands while the newer question is still out: its no counts.
  const [yes, no] = [held(), held()]
  host.state = yes.promise
  const asked = refreshBotTeams(bot)
  host.state = no.promise
  const askedLater = refreshBotTeams(bot)
  await act(async () => {
    yes.resolve(ready)
    await asked
    no.resolve(off)
    await askedLater
  })
  expect(result.current.status).toBe('off')
  // And the other way round, a later yes opens the gate again.
  const [yes2, no2] = [held(), held()]
  await act(() => offer(on))
  host.state = no2.promise
  const earlier = refreshBotTeams({ ...bot, id: 'earlier' })
  host.state = yes2.promise
  const later = refreshBotTeams({ ...bot, id: 'later' })
  await act(async () => {
    no2.resolve(off)
    await earlier
  })
  expect(result.current.status).toBe('off')
  await act(async () => {
    yes2.resolve(ready)
    await later
  })
  expect(result.current.status).toBe('on')
})
