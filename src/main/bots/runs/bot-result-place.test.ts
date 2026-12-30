import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import {
  registerLocalChatActions,
  type LocalChatActionRuntime,
  type LocalChatActions
} from '../../local-connectors/chat-actions'
import { larkChatActions } from '../../lark/lark-actions'
import { LarkRestClient } from '../../lark/lark-rest-client'
import { botResultPlaces, type ResultPlacesCloud } from './bot-result-place'

const LARK_REF = 'lark:cli_1:oc_1'
const SLACK_REF = 'slack:T1:C1'
const launch = { ref: LARK_REF, name: 'Launch' }
const ops = { ref: SLACK_REF, name: '#ops', workspace: 'Acme' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only what the bot is connected to.
const bot = {
  id: 'bot-1',
  name: 'Harbor',
  slack: { appId: 'A1', teamId: 'T1' },
  larkApps: [{ appId: 'cli_1', botName: 'Harbor' }]
} as unknown as Bot
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handed on to the app alone, which is a stand-in here.
const runtime = {} as LocalChatActionRuntime

let unregister = () => {}
afterEach(() => {
  unregister()
  vi.useRealTimers()
})

function larkWith(resultPlaces: LocalChatActions['resultPlaces']) {
  unregister()
  unregister = registerLocalChatActions({
    source: 'lark',
    places: async () => [],
    capabilities: async () => null,
    resultPlace: async () => {
      throw new Error('not asked')
    },
    resultPlaces,
    act: async () => ({ ok: true, result: {} })
  })
}
const hasLaunch = async () => ({ places: [launch], state: 'complete' as const })

/** An Orca Cloud with these features (null: not connected) and this answer (null: none). */
function cloudWith(features: string[] | null, answer: unknown) {
  const asked: unknown[] = []
  const cloud: ResultPlacesCloud = {
    cloudFeatures: () => features && new Set(features),
    withConnection: async (run) => await run(),
    call: async (path, body, schema) => {
      asked.push([path, body])
      return answer
        ? { ok: true, value: schema.parse(answer) }
        : { ok: false, status: 503, error: null, retryAfterMs: null }
    }
  }
  return { cloud, asked }
}

const listing = ['results.places']
const slack = { source: 'slack', places: [ops], state: 'more' }
const inSlack = { ...ops, app: 'slack' }
const inLark = { ...launch, app: 'lark' }

it('never takes a list for a saved place that is gone, only our own records', async () => {
  larkWith(hasLaunch)
  const { cloud, asked } = cloudWith(listing, { apps: [slack], saved: { gone: true } })
  const list = (more: { query?: string; saved?: string }, of = bot) =>
    botResultPlaces(runtime, cloud, of, more)
  const whole = { places: [inSlack, inLark], failed: [], more: ['slack'] }
  expect(await list({ saved: SLACK_REF })).toEqual({ ...whole, saved: { gone: true } })
  expect((await list({ query: 'ops', saved: SLACK_REF })).places).toEqual([inSlack])
  const path = '/v1/connector/bots/bot-1/result-places'
  expect(asked.splice(0)).toEqual([
    [path, { search: undefined, saved: SLACK_REF }],
    [path, { search: 'ops', saved: SLACK_REF }]
  ])

  const quiet = cloudWith(listing, { apps: [slack] })
  const saved = async (ref: string, of = bot) =>
    (await botResultPlaces(runtime, quiet.cloud, of, { saved: ref })).saved
  expect(await saved(LARK_REF)).toEqual({ name: 'Launch' })
  expect(await saved('feishu:cli_1:oc_1')).toEqual({ name: 'Launch' })
  // The list has other groups only: a post there may still work.
  expect(await saved('lark:cli_1:oc_2')).toBeUndefined()
  expect(await saved('')).toBeUndefined()
  // That Lark app, then a whole chat app, was disconnected from the bot.
  expect(await saved('lark:cli_2:oc_1')).toEqual({ gone: true })
  expect(await saved('discord:7:8')).toEqual({ gone: true })
  expect(quiet.asked).toEqual(quiet.asked.map(() => [path, {}]))

  const asksLark = vi.fn(hasLaunch)
  larkWith(asksLark)
  expect(await saved(LARK_REF, { ...bot, larkApps: [] })).toEqual({ gone: true })
  expect(asksLark).not.toHaveBeenCalled()
})

it('keeps the other lists when one app fails, is slow or is not listed yet', async () => {
  larkWith(hasLaunch)
  const list = (cloud: ResultPlacesCloud, of = bot) =>
    botResultPlaces(runtime, cloud, of, { saved: SLACK_REF })
  // Never half a list: an older cloud, or one that lists nothing for an app the bot is in.
  expect((await list(cloudWith(['refs'], null).cloud)).places).toBeNull()
  expect((await list(cloudWith(listing, { apps: [] }).cloud)).places).toBeNull()

  // This cloud takes no Discord yet, and Teams is in no list.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only what the bot is connected to.
  const inMore = {
    ...bot,
    discordServers: [{ guildId: '7', guildName: 'Boats' }],
    teamsCompanies: [{ tenantId: 't-1', state: 'installed' }]
  } as unknown as Bot
  const teams = [...listing, 'teams']
  expect(await list(cloudWith(teams, { apps: [slack] }).cloud, inMore)).toEqual({
    places: [inSlack, inLark],
    failed: [],
    more: ['slack']
  })
  const rejects = { ...cloudWith(teams, null).cloud, call: () => Promise.reject(new Error('cut')) }
  for (const cloud of [cloudWith(teams, null).cloud, rejects]) {
    expect(await list(cloud, inMore)).toEqual({ places: [inLark], failed: ['slack'], more: [] })
  }
  expect((await list(cloudWith(null, null).cloud)).failed).toEqual(['slack'])

  vi.useFakeTimers()
  const never = () => new Promise<never>(() => {})
  const { cloud } = cloudWith(listing, { apps: [slack] })
  larkWith(never)
  const withoutLark = list(cloud)
  await vi.advanceTimersByTimeAsync(29_000)
  expect(await withoutLark).toEqual({ places: [inSlack], failed: ['lark'], more: ['slack'] })
  larkWith(hasLaunch)
  const withoutCloud = list({ ...cloud, call: never })
  await vi.advanceTimersByTimeAsync(29_000)
  expect(await withoutCloud).toEqual({ places: [inLark], failed: ['slack'], more: [] })
})

it.each([
  ['no data', {}, 1],
  ['no groups', { has_more: false }, 1],
  ['a group without its id', { items: [{ name: 'Lost' }], has_more: false }, 1],
  ['more without saying where', { items: [], has_more: true }, 1],
  ['a request to slow down', null, 1],
  ['an empty last page', { items: [], has_more: false }, 0]
])('says a Feishu / Lark list with %s is no whole one', async (_, last, failures) => {
  const answers = [
    { items: [{ chat_id: 'oc_1', name: 'Launch' }], has_more: true, page_token: '2' },
    last
  ]
  const asked: string[] = []
  const client = new LarkRestClient({
    appId: 'cli_1',
    appSecret: 'secret',
    region: 'lark',
    fetchImpl: async (url) => {
      if (String(url).includes('tenant_access_token')) {
        return Response.json({ code: 0, tenant_access_token: 't', expire: 7200 })
      }
      asked.push(String(url))
      const data = answers.shift()
      return data
        ? Response.json({ code: 0, data })
        : Response.json({ code: 99991400, msg: 'slow down' }, { status: 429 })
    }
  })
  const larkHost = {
    getRestClient: () => client,
    stateStore: {},
    listAppStates: async () => [{ appId: 'cli_1', botId: 'bot-1' }]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
  const withHost = { parts: { bots: { larkHost } } } as unknown as LocalChatActionRuntime
  unregister = registerLocalChatActions(larkChatActions)
  const list = await botResultPlaces(withHost, null, { ...bot, slack: null }, {})
  expect(list.places).toMatchObject([inLark])
  expect(list.failed).toHaveLength(failures)
  expect(asked).toHaveLength(2)
})

it('keeps the groups of one Feishu / Lark app while another never gets signed in', async () => {
  vi.useFakeTimers()
  const clientOf = (appId: string, signsIn: boolean) =>
    new LarkRestClient({
      appId,
      appSecret: 'secret',
      region: 'lark',
      fetchImpl: async (url) => {
        if (!String(url).includes('tenant_access_token')) {
          const items = [{ chat_id: 'oc_1', name: 'Launch' }]
          return Response.json({ code: 0, data: { items, has_more: false } })
        }
        return signsIn
          ? Response.json({ code: 0, tenant_access_token: 't', expire: 7200 })
          : await new Promise<never>(() => {})
      }
    })
  const larkHost = {
    getRestClient: (appId: string) => clientOf(appId, appId === 'cli_1'),
    stateStore: {},
    listAppStates: async () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host is read.
  const withHost = { parts: { bots: { larkHost } } } as unknown as LocalChatActionRuntime
  unregister = registerLocalChatActions(larkChatActions)
  const larkApps = [
    ...bot.larkApps!,
    { appId: 'cli_2', botName: 'Harbor', region: 'lark' as const }
  ]
  const asked = botResultPlaces(withHost, null, { ...bot, slack: null, larkApps }, {})
  await vi.advanceTimersByTimeAsync(13_000)
  const { places, failed } = await asked
  expect(places).toMatchObject([inLark])
  expect(failed).toEqual(['lark'])
})
