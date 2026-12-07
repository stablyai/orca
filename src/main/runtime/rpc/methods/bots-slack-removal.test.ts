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
      getConnectorCloud: () => ({
        call,
        signedInAccount: knownAccount,
        knownAccount,
        cloudFeatures: () => null
      })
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
