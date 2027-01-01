import { expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import type { RpcContext } from '../../../core'
import { BOT_SLACK_METHODS } from './bots-slack'

const app = { teamId: 'T1', appId: 'A1' }
const otherApp = { teamId: 'T2', appId: 'A2' }
const saved = { id: 'bot-1', slack: app, slackApps: [app, otherApp] }

function removeFromT1({
  call,
  update,
  knownAccount = () => 'account-1'
}: {
  call: ReturnType<typeof vi.fn>
  update: (botId: string, edit: (bot: Bot) => BotHostUpdates | null) => void
  knownAccount?: () => string
}) {
  const method = BOT_SLACK_METHODS.find((entry) => entry.name === 'bots.slack.remove')!
  const context = {
    runtime: {
      parts: {
        bots: {
          notifyConnectorStatusChanged: () => {},
          getConnectorCloud: () => ({ call, knownAccount, cloudFeatures: () => null }),
          records: { assertEnabled: () => {}, list: () => [saved], update }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this handler is selected by name and receives valid removal parameters.
  const params = { botId: saved.id, teamId: 'T1' } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal only uses the connector client and bot catalog methods above.
  const rpcContext = context as unknown as RpcContext
  return method.handler(params, rpcContext)
}

type Edit = (bot: Bot) => BotHostUpdates | null

function editSaved(edit: Edit, record: typeof saved = saved): BotHostUpdates | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal only reads this bot's Slack records.
  return edit(record as Bot)
}

it('clears the selected record without deleting a different workspace on older Cloud', async () => {
  const call = vi.fn().mockResolvedValue({
    ok: true,
    value: { state: 'created', ...otherApp }
  })
  let updates: BotHostUpdates | null = null
  const result = await removeFromT1({
    call,
    update: (_, edit) => {
      updates = editSaved(edit)
    }
  })
  expect(result).toEqual({ ok: true, value: undefined })
  expect(call.mock.calls.map((args) => [args[0], args[3]?.method])).toEqual([
    ['/v1/connector/bots/bot-1/slack?team=T1', 'GET']
  ])
  expect(updates).toEqual({
    slackApps: [{ appId: 'A2', teamId: 'T2' }],
    slackRemoved: ['T1']
  })
})

it('rejects local cleanup queued across an account switch after Cloud removed the workspace', async () => {
  let account = 'account-1'
  const call = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: { state: 'created', ...app } })
    .mockResolvedValueOnce({ ok: true, value: undefined })
  const result = await removeFromT1({
    call,
    knownAccount: () => account,
    update: (_, edit) => {
      account = 'account-2'
      expect(editSaved(edit)).toBeNull()
    }
  })
  expect(call.mock.calls.map((args) => args[3]?.method)).toEqual(['GET', 'DELETE'])
  expect(result).toEqual({ ok: false, error: 'account_changed' })
})

type CloudCall = (
  path: string,
  body: unknown,
  schema: unknown,
  options?: { method?: string }
) => Promise<unknown>

/** A bot record that saves updates the way the host does, so removal and the state read see each other. */
function liveBot(call: CloudCall, initial: Bot) {
  let bot = initial
  const cloud = {
    call,
    knownAccount: () => 'account-1',
    signedInAccount: () => 'account-1',
    cloudFeatures: () => new Set(['slack.teams']),
    withConnection: (run: () => Promise<unknown>) => run()
  }
  const context = {
    runtime: {
      parts: {
        bots: {
          notifyConnectorStatusChanged: () => {},
          getConnectorCloud: () => cloud,
          records: {
            assertEnabled: () => {},
            list: () => [bot],
            update: async (_id: string, edit: (now: Bot) => BotHostUpdates | null) => {
              const updates = edit(bot)
              if (updates) {
                bot = applyBotUpdates(bot, updates)
              }
            }
          }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the connector and bot catalog methods above are used.
  const rpcContext = context as unknown as RpcContext
  const run = (name: string, params: object) =>
    BOT_SLACK_METHODS.find((entry) => entry.name === name)!.handler(params as never, rpcContext)
  return {
    remove: (teamId: string) => run('bots.slack.remove', { botId: bot.id, teamId }),
    state: (teamId: string) => run('bots.slack.state', { botId: bot.id, teamId }),
    setUp: (teamId: string) => run('bots.slack.setUpApp', { botId: bot.id, teamId }),
    bot: () => bot
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields removal and state read.
const fullSaved = {
  id: 'bot-1',
  name: 'Scout',
  members: [],
  slack: app,
  slackApps: [app, otherApp]
} as unknown as Bot

const createdT1 = {
  state: 'created',
  teamId: 'T1',
  appId: 'A1',
  teams: [{ state: 'created', teamId: 'T1', appId: 'A1' }],
  viaOrca: [{ teamId: 'T1', step: 'ready' }]
}

it('clears a deleted app locally when Cloud says its token is gone, and does not add it back', async () => {
  const call = vi.fn(async (path: string, _body: unknown, _schema: unknown, options?: { method?: string }) => {
    if (options?.method === 'DELETE') {
      return { ok: false, status: 502, error: 'token_revoked' }
    }
    if (path.includes('/links')) {
      return { ok: false, status: 404, error: null }
    }
    return { ok: true, value: createdT1 }
  })
  const flow = liveBot(call, fullSaved)
  expect(await flow.remove('T1')).toEqual({ ok: true, value: undefined })
  expect(flow.bot().slackApps?.map((entry) => entry.teamId)).toEqual(['T2'])
  expect(flow.bot().slackRemoved).toEqual(['T1'])
  await flow.state('T1')
  expect(flow.bot().slackApps?.map((entry) => entry.teamId)).toEqual(['T2'])
  expect(flow.bot().slackPending).toBeUndefined()
})

it('returns a genuine failure and keeps the record for a later try', async () => {
  const call = vi.fn(async (_path: string, _body: unknown, _schema: unknown, options?: { method?: string }) => {
    if (options?.method === 'DELETE') {
      return { ok: false, status: 502, error: 'slack_unavailable' }
    }
    return { ok: true, value: undefined }
  })
  const flow = liveBot(call, fullSaved)
  expect(await flow.remove('T1')).toEqual({ ok: false, error: 'slack_unavailable' })
  expect(call.mock.calls.map((args) => [args[0], args[3]?.method])).toEqual([
    ['/v1/connector/bots/bot-1/slack?team=T1', 'DELETE']
  ])
  expect(flow.bot().slackApps?.map((entry) => entry.teamId)).toEqual(['T1', 'T2'])
  expect(flow.bot().slackRemoved).toBeUndefined()
})

it('lets an explicit setup add the workspace again after it was removed', async () => {
  const call = vi.fn(async (path: string, _body: unknown, _schema: unknown, options?: { method?: string }) => {
    if (options?.method === 'DELETE') {
      return { ok: true, value: undefined }
    }
    if (path.endsWith('/apps')) {
      return {
        ok: true,
        value: {
          appId: 'A1',
          authorizeUrl: 'https://slack.com/oauth/v2/authorize?client_id=1.1',
          expiresAt: 1_900_000_000_000
        }
      }
    }
    return { ok: false, status: 404, error: null }
  })
  const flow = liveBot(call, fullSaved)
  expect(await flow.remove('T1')).toEqual({ ok: true, value: undefined })
  expect(flow.bot().slackRemoved).toEqual(['T1'])
  expect(await flow.setUp('T1')).toMatchObject({ ok: true })
  expect(flow.bot().slackRemoved).toEqual([])
  expect(flow.bot().slackApps?.map((entry) => entry.teamId)).toEqual(['T2', 'T1'])
})
