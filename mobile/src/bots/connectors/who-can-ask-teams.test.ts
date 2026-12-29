import { expect, it, vi } from 'vitest'
import type { Translate } from '../../i18n/mobile-i18n'
import * as rpc from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { triage } from '../send-to-bot/task-bot.test-fixture'
import { whoCanAskConnectors } from './who-can-ask-connectors'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const MAYA = '22222222-2222-4222-8222-222222222222'
const t: Translate = (_key, fallback, options) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name]))

const listsOf = (canFindTeams: boolean, state: 'installed' | 'review' = 'installed') => {
  const client = rpc.createFakeRpcClient()
  const none = { value: null, checking: false }
  const lists = whoCanAskConnectors({
    client,
    bot: {
      ...triage,
      teamsCompanies: [
        { companyId: COMPANY, state, since: 1, domain: 'harbor.example' },
        { companyId: OTHER, state: 'installed', since: 1 }
      ],
      members: [{ id: MAYA, name: 'Maya', source: 'teams', workspaceId: OTHER }]
    },
    hostName: 'Desk',
    t,
    slack: { view: { status: 'loading' } },
    linear: none,
    github: none,
    chatApps: { canFind: true, discordOwnerIds: [] },
    canFindTeams
  }).filter(({ kind }) => kind === 'teams')
  return { client, lists }
}

it('finds people in one company, and adds them to that company alone', async () => {
  const { client, lists } = listsOf(true)
  expect(lists.map(({ key, listed }) => [key, listed.length])).toEqual([
    [`teams:${COMPANY}`, 0],
    [`teams:${OTHER}`, 1]
  ])
  const [harbor] = lists
  expect(harbor?.stamp).toEqual({ source: 'teams', workspaceId: COMPANY })
  const found = harbor?.search?.('may')
  const [request] = client.requests
  expect(request?.args.slice(0, 2)).toEqual([
    'bots.teams.people',
    { botId: triage.id, companyId: COMPANY, query: 'may' }
  ])
  const people = [{ id: MAYA, name: 'Maya', detail: 'maya@harbor.example' }]
  request?.resolve(rpc.rpcSuccess('1', { ok: true, value: { people, complete: true } }))
  expect(await found).toEqual({
    ok: true,
    value: {
      members: [{ id: MAYA, name: 'Maya', handle: 'maya@harbor.example' }],
      complete: true
    }
  })
})

it('asks nobody on an older computer, or before the company has the assistant', () => {
  const [older] = listsOf(false).lists
  expect(older).toMatchObject({ search: null, needsUpdate: true, notYet: '' })
  const [waiting, ready] = listsOf(true, 'review').lists
  expect(waiting?.search).toBeNull()
  expect(waiting?.notYet).toMatch(/^Finish setup first/)
  expect(ready?.search).not.toBeNull()
})
