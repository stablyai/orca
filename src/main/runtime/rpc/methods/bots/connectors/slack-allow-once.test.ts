// One Slack approval for a whole workspace, on the bot's computer: what leaves it, whose approval it
// uses, and what it remembers. Statuses and bodies are the connector's own.
import { beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { requestConnector } from '../../../../../connector-cloud/connector-cloud-request'
import type { RpcContext } from '../../../core'
import { BOT_SLACK_METHODS } from './bots-slack'

vi.mock('../../../../../orca-profiles/cloud-auth/active-team-capabilities', async (original) => ({
  ...(await original<object>()),
  getActiveOrcaSessionAccount: () => account
}))
const TODAY = {
  appId: 'A3',
  authorizeUrl: 'https://slack.com/oauth/v2/authorize?client_id=1.3',
  expiresAt: 1_900_000_000_000
}
const waiting = {
  state: 'not_created',
  teams: [],
  viaOrca: [{ teamId: 'T1', step: 'waiting' }]
}

let bot: Bot
let account = 'sam'
/** Runs while the cloud's answer is on its way. */
let meanwhile = (): void => {}
const sent: unknown[] = []
const answers: { status: number; body: unknown }[] = []

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields Slack setup reads.
  bot = { id: 'scout', name: 'Scout', members: [], slack: null } as unknown as Bot
  account = 'sam'
  meanwhile = () => {}
  sent.length = 0
  answers.length = 0
})

const cloud = {
  knownAccount: () => account,
  signedInAccount: () => account,
  cloudFeatures: () => new Set(['slack.teams']),
  withConnection: (run: () => Promise<unknown>) => run(),
  call: (
    path: string,
    body: unknown,
    schema: Parameters<typeof requestConnector>[1],
    options?: Pick<Parameters<typeof requestConnector>[0], 'method'>
  ) =>
    requestConnector(
      {
        url: `https://connector.example${path}`,
        body,
        method: options?.method,
        token: 't',
        fetchImpl: async (_url: unknown, init?: RequestInit) => {
          sent.push([init?.method, init?.body])
          meanwhile()
          const { status, body: answer } = answers.shift()!
          return status === 204 ? new Response(null, { status }) : Response.json(answer, { status })
        }
      },
      schema
    )
}

function call(name: string, params: object, callerScope?: object): Promise<unknown> {
  const context = {
    callerScope,
    runtime: {
      parts: {
        bots: {
          notifyConnectorStatusChanged: vi.fn(),
          getConnectorCloud: () => cloud,
          records: {
            assertEnabled: () => {},
            list: () => [bot],
            update: async (_id: string, edit: (now: Bot) => BotHostUpdates | null) => {
              const updates = edit(bot)
              bot = updates ? applyBotUpdates(bot, updates) : bot
            }
          }
        }
      }
    }
  }
  const method = BOT_SLACK_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method's own parse.
  const parsed = method.params!.parse(params) as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the methods read only this much of the context.
  return Promise.resolve(method.handler(parsed, context as unknown as RpcContext))
}
const setUp = (extra: object = {}, scope?: object) =>
  call('bots.slack.setUpApp', { botId: 'scout', teamId: 'T1', ...extra }, scope)

it('asks as today without viaOrca, and never spends the owner’s approval for a teammate', async () => {
  const teammate = { kind: 'bot-share', botId: 'scout', accountId: 'lee' }
  answers.push({ status: 200, body: TODAY }, { status: 200, body: TODAY })
  expect(await setUp()).toEqual({ ok: true, value: TODAY })
  expect(await setUp({ viaOrca: true }, teammate)).toEqual({ ok: true, value: TODAY })
  expect(sent).toEqual([
    ['POST', '{"v":1,"teamId":"T1"}'],
    ['POST', '{"v":1,"teamId":"T1"}']
  ])
})

it('shows a teammate nothing of the owner’s approval', async () => {
  answers.push({ status: 200, body: waiting })
  const teammate = { kind: 'bot-share', botId: 'scout', accountId: 'lee' }
  expect(await call('bots.slack.state', { botId: 'scout' }, teammate)).toEqual({
    ok: true,
    value: { state: 'not_created', teams: [] }
  })
})

it('keeps a removed workspace removed while the cloud still lists its app, until it is set up again', async () => {
  const links = { status: 200, body: { links: [] } }
  const read = async (...listed: [teamId: string, state: string, step: string][]) => {
    const teams = listed.map(([teamId, state]) => ({
      state,
      teamId,
      appId: `A-${teamId}`,
      botUserId: 'U1',
      installerUserId: 'U2'
    }))
    const viaOrca = listed.map(([teamId, , step]) => ({ teamId, step }))
    answers.push({ status: 200, body: { ...teams[0], teams, viaOrca } }, links)
    await call('bots.slack.state', { botId: 'scout' })
    return bot.slackApps?.map((app) => app.teamId)
  }
  expect(await read(['T1', 'created', 'ready'])).toEqual(['T1'])

  answers.push({ status: 204, body: null })
  expect(await call('bots.slack.remove', { botId: 'scout', teamId: 'T1' })).toEqual({
    ok: true,
    value: undefined
  })
  expect(await read(['T1', 'created', 'ready'])).toEqual([])
  expect(await read(['T1', 'created', 'adding'])).toEqual([])
  expect(await read(['T1', 'installed', 'ready'], ['T2', 'created', 'ready'])).toEqual(['T2'])

  answers.push({ status: 200, body: { state: 'installed' } })
  await setUp({ viaOrca: true })
  expect(await read(['T1', 'installed', 'ready'])).toEqual(['T2', 'T1'])
})
