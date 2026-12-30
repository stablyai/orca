import { afterEach, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import {
  LocalPlaceRefusedError,
  registerLocalChatActions,
  type LocalChatActionRuntime,
  type LocalChatActions
} from '../../local-connectors/chat-actions'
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
afterEach(() => unregister())

function larkWith(resultPlace: LocalChatActions['resultPlace']) {
  unregister()
  unregister = registerLocalChatActions({
    source: 'lark',
    places: async () => [],
    capabilities: async () => null,
    resultPlace,
    resultPlaces: async () => ({ places: [launch], state: 'complete' }),
    act: async () => ({ ok: true, result: {} })
  })
}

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

it('never takes a list that failed, or an older cloud, for a saved place that is gone', async () => {
  larkWith(async () => ({ ref: LARK_REF, label: 'Launch', hasPerson: async () => true }))
  const list = (cloud: ResultPlacesCloud, more: { query?: string; saved?: string } = {}) =>
    botResultPlaces(runtime, cloud, bot, more)
  const slack = { source: 'slack', places: [ops], state: 'more' }
  const listing = ['results.places']

  const { cloud, asked } = cloudWith(listing, { apps: [slack], saved: { gone: true } })
  const inSlack = { ...ops, app: 'slack' }
  const inLark = { ...launch, app: 'lark' }
  expect(await list(cloud, { saved: SLACK_REF })).toEqual({
    places: [inSlack, inLark],
    failed: [],
    more: ['slack'],
    saved: { gone: true }
  })
  expect((await list(cloud, { query: 'ops', saved: LARK_REF })).places).toEqual([inSlack])
  const path = '/v1/connector/bots/bot-1/result-places'
  expect(asked).toEqual([
    [path, { search: undefined, saved: SLACK_REF }],
    [path, { search: 'ops', saved: undefined }]
  ])

  // Never half a list: an older cloud, or one that lists nothing for an app the bot is in.
  expect((await list(cloudWith(['refs'], null).cloud)).places).toBeNull()
  expect((await list(cloudWith(listing, { apps: [] }).cloud)).places).toBeNull()

  for (const cut of [cloudWith(null, null), cloudWith(listing, null)]) {
    expect(await list(cut.cloud, { saved: SLACK_REF })).toEqual({
      places: [inLark],
      failed: ['slack'],
      more: []
    })
  }

  larkWith(async () => {
    throw new Error('no answer')
  })
  expect(await list(cloud, { saved: LARK_REF })).not.toHaveProperty('saved')
  larkWith(async () => {
    throw new LocalPlaceRefusedError('not in it')
  })
  expect((await list(cloud, { saved: LARK_REF })).saved).toEqual({ gone: true })
  // Its app was disconnected from the bot.
  expect((await list(cloud, { saved: 'discord:7:8' })).saved).toEqual({ gone: true })
})
