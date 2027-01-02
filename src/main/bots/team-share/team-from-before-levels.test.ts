// A team saved by a version without levels, at the first starts with them. What this catches is the
// checks of a team's admins ending without a word, and somebody told of a loss they never had.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  personLevelsNews,
  viewerLevelsNews,
  type BotAccountShare
} from '#shared/bots/sharing/bot-team-shares'
import { botAutomationServiceOptions } from '../../automations/bot-automation-service-wiring'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { makeTestBot } from '../core/bot.test-fixture'
import { answerBotShare } from '../sharing/bot-team-share-deliveries'
import { BotShareRoles } from './bot-share-roles'
import { BotTeamEveryone } from './bot-team-everyone'

const NOW = Date.UTC(2027, 0, 1)
const ACME = { orgId: 'acme', ownerId: 'acct-maya', teamName: 'Acme' }
const email = (name: string) => `${name}@acme.example`
const shareOf = (name: string, acceptedAt?: number): BotAccountShare => ({
  kind: 'account',
  shareId: `team-k-${name}`,
  accountId: `acct-${name}`,
  email: email(name),
  addedAt: 1,
  acceptedAt
})

it('tells who had full access through the team, and keeps their checks running', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  onTestFinished(() => void vi.useRealTimers())
  const folder = mkdtempSync(join(tmpdir(), 'team-before-levels-'))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, 'roles.json')
  const saved = { ben: 'admin', ola: 'owner', lea: 'member', kim: 'admin' }
  const people = Object.entries(saved).map(([name, role]) => ({
    accountId: `acct-${name}`,
    email: email(name),
    role
  }))
  const scout = { ...ACME, key: 'k', readAt: NOW - 10 * 60_000, people }
  writeFileSync(file, JSON.stringify({ v: 1, teams: { scout } }))
  const now = { maya: 'owner', ben: 'member', ola: 'member', lea: 'admin', kim: 'admin' }
  const members = Object.entries(now).map(([name, role]) => ({
    userId: `acct-${name}`,
    email: email(name),
    displayName: name,
    role
  }))

  const shares = [shareOf('ben', 1), shareOf('ola', 1), shareOf('lea', 1), shareOf('kim')]
  let bot = makeTestBot({ id: 'scout', shares })
  const start = () => {
    const shareRoles = new BotShareRoles({ file: () => file, bots: () => [bot], changed: () => {} })
    const records = {
      list: () => [bot],
      update: async (_id: string, edit: unknown) => {
        bot = { ...bot, ...(typeof edit === 'function' ? edit(bot) : edit) }
        return bot
      },
      shareRoles
    }
    const everyone = new BotTeamEveryone({
      records,
      activeTeam: () => ACME,
      ask: async () => ({ status: 200, body: { teamPlan: true, members } }),
      account: () => ACME.ownerId,
      endShare: async () => {},
      sharingOn: () => true
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only who has the bot is read.
    const runtime = { parts: { bots: { records } } } as unknown as OrcaRuntimeService
    const { botPrecheckRefusal } = botAutomationServiceOptions(runtime)
    const stands = (name: string) => {
      const person = { botId: 'scout', accountId: `acct-${name}` }
      const home = { kind: 'bot' as const, botId: 'scout', home: person.accountId }
      return {
        access: shareRoles.accessOf(person),
        news: personLevelsNews(shareRoles.shareOf(person)),
        checks: botPrecheckRefusal(bot, home) === null
      }
    }
    return { records, everyone, all: () => ['ben', 'ola', 'lea', 'kim'].map(stands) }
  }

  const first = start()
  // A check that is due before anything else.
  expect(first.all().map(({ checks }) => checks)).toEqual([true, true, false, false])
  await first.everyone.sync()
  const had = { access: 'member', news: 'new', checks: true }
  const hadNot = { access: 'member', news: undefined, checks: false }
  expect(first.all()).toEqual([had, had, hadNot, hadNot])
  expect(viewerLevelsNews(bot)).toBe('new')

  // Who takes the bot only now lost nothing, also once Orca starts again.
  const kim = { botId: 'scout', accountId: 'acct-kim', shareId: 'team-k-kim' }
  await answerBotShare(first.records, { ...kim, answer: 'accepted' }, NOW)
  const second = start()
  await second.everyone.sync()
  expect(second.all()).toEqual([had, had, hadNot, hadNot])
})
