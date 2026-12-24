import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import type { RpcContext } from '../core'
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
      bots: { assertEnabled: () => {}, list: () => [saved], update },
      notifyConnectorStatusChanged: () => {},
      getConnectorCloud: () => ({ call, knownAccount, cloudFeatures: () => null })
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
  expect(updates).toEqual({ slackApps: [{ appId: 'A2', teamId: 'T2' }] })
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

it('clears the legacy workspace when a concurrent save fills in its owner', async () => {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: { state: 'created', ...app } })
    .mockResolvedValueOnce({ ok: true, value: undefined })
  const stamped = { ...app, ownerUserId: 'account-1' }
  let updates: BotHostUpdates | null = null
  const result = await removeFromT1({
    call,
    update: (_, edit) => {
      updates = editSaved(edit, { ...saved, slack: stamped, slackApps: [stamped, otherApp] })
    }
  })
  expect(result).toEqual({ ok: true, value: undefined })
  expect(updates).toEqual({ slackApps: [{ appId: 'A2', teamId: 'T2' }] })
})

it('forgetGrant clears uninstalled Slack apps (including legacy slack-only records) and keeps installed bots', async () => {
  const legacyUninstalled = { id: 'bot-legacy', slack: app }
  const multiUninstalled = { id: 'bot-multi', slack: app, slackApps: [app, otherApp] }
  const installedBot = { id: 'bot-live', slack: app, slackApps: [app] }
  const bots = [legacyUninstalled, multiUninstalled, installedBot]
  const call = vi.fn(
    async (path: string, _body: unknown, _schema: unknown, opts?: { method?: string }) => {
      if (path === '/v1/connector/slack/grants/T1' && opts?.method === 'DELETE') {
        return { ok: true, value: undefined }
      }
      if (path === '/v1/connector/bots/bot-legacy/slack?team=T1') {
        return { ok: true, value: { state: 'created', ...app } }
      }
      if (path === '/v1/connector/bots/bot-multi/slack?team=T1') {
        return { ok: true, value: { state: 'not_created' } }
      }
      if (path === '/v1/connector/bots/bot-live/slack?team=T1') {
        return {
          ok: true,
          value: {
            state: 'installed',
            ...app,
            botUserId: 'U-BOT',
            installerUserId: 'U-OWNER'
          }
        }
      }
      throw new Error(`Unexpected cloud call: ${opts?.method ?? 'POST'} ${path}`)
    }
  )
  const recorded = new Map<string, BotHostUpdates | null>()
  const method = BOT_SLACK_METHODS.find((entry) => entry.name === 'bots.slack.forgetGrant')!
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => bots,
        update: (botId: string, edit: Edit) => {
          const target = bots.find((entry) => entry.id === botId)!
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetGrant only reads Slack links.
          recorded.set(botId, edit(target as Bot))
        }
      },
      notifyConnectorStatusChanged: () => {},
      getConnectorCloud: () => ({ call, knownAccount: () => 'account-1' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetGrant accepts teamId.
  const result = await method.handler({ teamId: 'T1' } as never, context as unknown as RpcContext)
  expect(result).toEqual({ ok: true, value: undefined })
  expect(recorded.get('bot-legacy')).toEqual({ slackApps: [] })
  expect(recorded.get('bot-multi')).toEqual({ slackApps: [otherApp] })
  expect(recorded.has('bot-live')).toBe(false)
})

it('forgetGrant returns failure when local cleanup of an uninstalled Slack app fails', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const staleBot = { id: 'bot-stale', slack: app, slackApps: [app] }
    const call = vi.fn(
      async (path: string, _body: unknown, _schema: unknown, opts?: { method?: string }) => {
        if (path === '/v1/connector/slack/grants/T1' && opts?.method === 'DELETE') {
          return { ok: true, value: undefined }
        }
        if (path === '/v1/connector/bots/bot-stale/slack?team=T1') {
          return { ok: true, value: { state: 'created', ...app } }
        }
        throw new Error(`Unexpected cloud call: ${opts?.method ?? 'POST'} ${path}`)
      }
    )
    const method = BOT_SLACK_METHODS.find((entry) => entry.name === 'bots.slack.forgetGrant')!
    const context = {
      runtime: {
        bots: {
          assertEnabled: () => {},
          list: () => [staleBot],
          update: async () => {
            throw new Error('disk_full')
          }
        },
        notifyConnectorStatusChanged: () => {},
        getConnectorCloud: () => ({ call, knownAccount: () => 'account-1' })
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetGrant accepts teamId.
    const result = await method.handler({ teamId: 'T1' } as never, context as unknown as RpcContext)
    expect(result).toEqual({ ok: false, error: 'cloud_error' })
  } finally {
    consoleError.mockRestore()
  }
})

it('forgetGrant returns failure when slackState fails while still cleaning up other uninstalled bots', async () => {
  const failedReadBot = { id: 'bot-unread', slack: app, slackApps: [app] }
  const staleBot = { id: 'bot-stale', slack: app, slackApps: [app] }
  const installedBot = { id: 'bot-live', slack: app, slackApps: [app] }
  const bots = [failedReadBot, staleBot, installedBot]
  const call = vi.fn(
    async (path: string, _body: unknown, _schema: unknown, opts?: { method?: string }) => {
      if (path === '/v1/connector/slack/grants/T1' && opts?.method === 'DELETE') {
        return { ok: true, value: undefined }
      }
      if (path === '/v1/connector/bots/bot-unread/slack?team=T1') {
        return { ok: false, status: 503, error: 'slack_unavailable', retryAfterMs: null }
      }
      if (path === '/v1/connector/bots/bot-stale/slack?team=T1') {
        return { ok: true, value: { state: 'created', ...app } }
      }
      if (path === '/v1/connector/bots/bot-live/slack?team=T1') {
        return {
          ok: true,
          value: {
            state: 'installed',
            ...app,
            botUserId: 'U-BOT',
            installerUserId: 'U-OWNER'
          }
        }
      }
      throw new Error(`Unexpected cloud call: ${opts?.method ?? 'POST'} ${path}`)
    }
  )
  const recorded = new Map<string, BotHostUpdates | null>()
  const method = BOT_SLACK_METHODS.find((entry) => entry.name === 'bots.slack.forgetGrant')!
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => bots,
        update: (botId: string, edit: Edit) => {
          const target = bots.find((entry) => entry.id === botId)!
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetGrant only reads Slack links.
          recorded.set(botId, edit(target as Bot))
        }
      },
      notifyConnectorStatusChanged: () => {},
      getConnectorCloud: () => ({ call, knownAccount: () => 'account-1' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetGrant accepts teamId.
  const result = await method.handler({ teamId: 'T1' } as never, context as unknown as RpcContext)
  expect(result).toEqual({ ok: false, error: 'slack_unavailable' })
  expect(recorded.has('bot-unread')).toBe(false)
  expect(recorded.get('bot-stale')).toEqual({ slackApps: [] })
  expect(recorded.has('bot-live')).toBe(false)
})
