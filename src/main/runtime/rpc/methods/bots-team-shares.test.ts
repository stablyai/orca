import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_TEAM_SHARES_METHODS } from './bots-team-shares'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

describe('bots.teamShares.add', () => {
  it('emails invites one at a time, so the cloud never refuses one as a concurrent send', async () => {
    let bot: Partial<Bot> = { id: 'b1', name: 'Ada', shares: [] }
    let inFlight = 0
    let most = 0
    const add = BOT_TEAM_SHARES_METHODS.find((method) => method.name === 'bots.teamShares.add')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const context = {
      runtime: {
        bots: {
          update: async (_id: string, edit: (saved: Partial<Bot>) => Partial<Bot>) => {
            bot = { ...bot, ...edit(bot) }
            return bot
          }
        },
        // The cloud answers a second send that overlaps the first with 429: not sent.
        botCloudAuth: async () => {
          inFlight += 1
          most = Math.max(most, inFlight)
          await Promise.resolve()
          await Promise.resolve()
          inFlight -= 1
          return { status: 'ok', value: inFlight === 0 }
        }
      }
    } as unknown as Parameters<typeof add.handler>[1]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: add answers { bot, added }.
    const { added } = (await add.handler(
      { botId: 'b1', emails: ['a@example.com', 'b@example.com', 'c@example.com'] },
      context
    )) as { added: { kind: string; emailedAt?: number }[] }
    expect(most).toBe(1)
    expect(added.every((share) => share.kind === 'invite' && share.emailedAt !== undefined)).toBe(
      true
    )
  })
})

it('refuses a teammate’s invite, removal or resend in the handler too, the share list untouched', async () => {
  const update = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these context fields before refusing.
  const context = {
    runtime: { bots: { update, list: () => [] } },
    callerScope: { kind: 'bot-share', botId: 'b1', accountId: 'a1', workspaceTier: true }
  } as unknown as Parameters<(typeof BOT_TEAM_SHARES_METHODS)[number]['handler']>[1]
  for (const [name, params] of [
    ['bots.teamShares.add', { botId: 'b1', emails: ['x@example.com'] }],
    ['bots.teamShares.remove', { botId: 'b1', shareId: 's1' }],
    ['bots.teamShares.resend', { botId: 'b1', shareId: 's1' }]
  ] as const) {
    const method = BOT_TEAM_SHARES_METHODS.find((entry) => entry.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each params object is that method's shape.
    await expect(method.handler(params as never, context), name).rejects.toThrow()
  }
  expect(update).not.toHaveBeenCalled()
})

it('refuses the owner’s invite, removal or resend while sharing is off, the share list untouched', async () => {
  delete process.env.ORCA_TEST_TEAM_SHARING
  const update = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these context fields before refusing.
  const context = {
    runtime: { bots: { update, list: () => [] } },
    callerScope: { kind: 'desktop' }
  } as unknown as Parameters<(typeof BOT_TEAM_SHARES_METHODS)[number]['handler']>[1]
  for (const [name, params] of [
    ['bots.teamShares.add', { botId: 'b1', emails: ['x@example.com'] }],
    ['bots.teamShares.remove', { botId: 'b1', shareId: 's1' }],
    ['bots.teamShares.resend', { botId: 'b1', shareId: 's1' }]
  ] as const) {
    const method = BOT_TEAM_SHARES_METHODS.find((entry) => entry.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each params object is that method's shape.
    await expect(method.handler(params as never, context), name).rejects.toThrow(
      'Sharing with teammates is not on'
    )
  }
  expect(update).not.toHaveBeenCalled()
})
