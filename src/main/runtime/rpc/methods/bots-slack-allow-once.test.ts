// One Slack approval for a whole workspace, on the bot's computer: what leaves it, whose approval it
// uses, and what it remembers. Statuses and bodies are the connector's own.
import { beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { slackRows } from '../../../../shared/bots/connectors/bot-slack-setup-teams'
import { applyBotUpdates, type BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import { requestConnector } from '../../../connector-cloud/connector-cloud-request'
import type { RpcContext } from '../core'
import { BOT_SLACK_METHODS } from './bots-slack'

vi.mock('../../../orca-profiles/cloud-auth/active-team-capabilities', async (original) => ({
  ...(await original<object>()),
  getActiveOrcaSessionAccount: () => account
}))

const ALLOW = {
  state: 'allow',
  authorizeUrl: 'https://slack.com/oauth/v2/authorize?client_id=1.1',
  expiresAt: 1_900_000_000_000
}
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
const app = {
  state: 'installed',
  teamId: 'T1',
  appId: 'A2',
  botUserId: 'UB',
  installerUserId: 'U1'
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
      notifyConnectorStatusChanged: vi.fn(),
      getConnectorCloud: () => cloud,
      bots: {
        assertEnabled: () => {},
        list: () => [bot],
        update: async (_id: string, edit: (now: Bot) => BotHostUpdates | null) => {
          const updates = edit(bot)
          bot = updates ? applyBotUpdates(bot, updates) : bot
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

it('asks the admin for the owner, never for a teammate', async () => {
  const ask = { viaOrca: true, adminRequest: 'send' }
  const requested = { ...TODAY, adminApproval: 'requested' }
  answers.push({ status: 200, body: requested }, { status: 200, body: TODAY })
  expect(await setUp(ask)).toEqual({ ok: true, value: requested })
  await setUp(ask, { kind: 'bot-share', botId: 'scout', accountId: 'lee' })
  expect(sent).toEqual([
    ['POST', '{"v":1,"teamId":"T1","viaOrca":true,"adminRequest":"send"}'],
    ['POST', '{"v":1,"teamId":"T1"}']
  ])
})

it('passes the question about an admin on for a named account too', async () => {
  const requested = { ...TODAY, adminApproval: 'requested' }
  const named = { botId: 'scout', teamId: 'T1', viaOrca: true, adminRequest: 'offer' }
  const send = () => call('bots.slack.setUpAppForAccount', { ...named, expectedAccountId: 'sam' })
  answers.push({ status: 200, body: requested })
  expect(await send()).toEqual({ ok: true, value: requested })
  account = 'lee'
  expect(await send()).toEqual({ ok: false, error: 'account_changed' })
  expect(sent).toEqual([['POST', '{"v":1,"teamId":"T1","viaOrca":true,"adminRequest":"offer"}']])
})

it('shows a teammate nothing of the owner’s approval', async () => {
  answers.push({ status: 200, body: waiting })
  const teammate = { kind: 'bot-share', botId: 'scout', accountId: 'lee' }
  expect(await call('bots.slack.state', { botId: 'scout' }, teammate)).toEqual({
    ok: true,
    value: { state: 'not_created', teams: [] }
  })
})

it('records today’s link as today when the cloud has no such workspace', async () => {
  answers.push({ status: 200, body: TODAY })
  await setUp({ viaOrca: true })
  expect(bot.slackApps).toEqual([{ appId: 'A3', teamId: 'T1' }])
  expect(bot.slackPending).toBeUndefined()
})

it('remembers a setup waiting for Slack, and records the bot on the read that first has it', async () => {
  answers.push({ status: 200, body: ALLOW }, { status: 200, body: waiting })
  expect(await setUp({ viaOrca: true })).toEqual({ ok: true, value: ALLOW })
  await call('bots.slack.state', { botId: 'scout' })
  expect(bot).toMatchObject({ slackPending: 'T1', slack: null })
  answers.push({ status: 200, body: { ...app, teams: [app] } })
  await call('bots.slack.state', { botId: 'scout' })
  // Orca still adds it: the app is there, so nothing waits any more.
  answers.push({ status: 200, body: { state: 'adding' } })
  await setUp({ viaOrca: true })
  expect(bot.slackApps).toEqual([{ appId: 'A2', teamId: 'T1' }])
  expect(bot.slackPending).toBeUndefined()
})

it('remembers nothing of a setup that was busy, and keeps the workspace already waiting', async () => {
  const busy = { state: 'busy' }
  answers.push({ status: 200, body: busy })
  expect(await setUp({ viaOrca: true })).toEqual({ ok: true, value: busy })
  expect(slackRows(bot).teamIds).toEqual([])
  answers.push(
    { status: 200, body: ALLOW },
    { status: 200, body: busy },
    { status: 200, body: { state: 'adding' } }
  )
  await setUp({ viaOrca: true })
  await setUp({ viaOrca: true, teamId: 'T2' })
  expect(slackRows(bot).teamIds).toEqual(['T1'])
  // Sent again once the other bot is done: this one starts.
  await setUp({ viaOrca: true, teamId: 'T2' })
  expect(slackRows(bot).teamIds).toEqual(['T2'])
})

it('forgets a waiting setup once it is removed', async () => {
  answers.push({ status: 200, body: ALLOW }, { status: 204, body: null })
  await setUp({ viaOrca: true })
  await call('bots.slack.remove', { botId: 'scout', teamId: 'T1' })
  expect(bot.slackPending).toBeUndefined()
})

it('records nothing from a read during which another account signed in', async () => {
  answers.push({ status: 200, body: ALLOW }, { status: 200, body: { ...app, teams: [app] } })
  await setUp({ viaOrca: true })
  meanwhile = () => void (account = 'lee')
  await call('bots.slack.state', { botId: 'scout' })
  expect(bot).toMatchObject({ slackPending: 'T1', slack: null })
})

it('records every workspace Orca added the bot to, not only the last one started', async () => {
  answers.push({ status: 200, body: ALLOW }, { status: 200, body: ALLOW })
  await setUp({ viaOrca: true })
  await setUp({ viaOrca: true, teamId: 'T2' })
  const viaOrca = [
    { teamId: 'T1', step: 'ready' },
    { teamId: 'T2', step: 'waiting' }
  ]
  const second = { ...app, teamId: 'T2', appId: 'A9' }
  answers.push({ status: 200, body: { ...app, teams: [app], viaOrca } })
  await call('bots.slack.state', { botId: 'scout' })
  expect(bot.slackApps).toEqual([{ appId: 'A2', teamId: 'T1' }])
  expect(bot.slackPending).toBe('T2')
  answers.push({ status: 200, body: { ...app, teams: [app, second], viaOrca } })
  await call('bots.slack.state', { botId: 'scout' })
  expect(bot.slackApps).toEqual([
    { appId: 'A2', teamId: 'T1' },
    { appId: 'A9', teamId: 'T2' }
  ])
  expect(bot.slackPending).toBeUndefined()
})

it('does not bring back a workspace removed during the read, or a colleague’s', async () => {
  const viaOrca = [{ teamId: 'T1', step: 'ready' }]
  bot = applyBotUpdates(bot, { slackApps: [{ appId: 'A2', teamId: 'T1' }] })
  meanwhile = () => void (bot = applyBotUpdates(bot, { slackApps: [] }))
  answers.push({ status: 200, body: { ...app, teams: [app], viaOrca } })
  await call('bots.slack.state', { botId: 'scout' })
  meanwhile = () => {}
  const colleague = [{ teamId: 'T1', step: 'allow' }]
  answers.push({ status: 200, body: { ...app, teams: [app], viaOrca: colleague } })
  await call('bots.slack.state', { botId: 'scout' })
  expect(bot.slackApps).toEqual([])
})
