// A team saved by a version without levels, at the first start with them. What this catches is the
// checks of a team's admins ending without a word, and somebody let in only now taken for one of them.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  personLevelsNews,
  viewerLevelsNews,
  type BotAccountShare
} from '#shared/bots/sharing/bot-team-shares'
import { botAutomationServiceOptions } from '../../automations/bot-automation-service-wiring'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BotController } from '../core/bot-controller'
import { root, start } from '../move/bot-arrival.test-fixture'
import { answerBotShare } from '../sharing/bot-team-share-deliveries'

const NAMES = ['ben', 'ola', 'lea', 'kim']
const email = (name: string) => `${name}@acme.example`
const shareOf = (name: string, acceptedAt?: number): BotAccountShare => ({
  kind: 'account',
  shareId: `team-k-${name}`,
  accountId: `acct-${name}`,
  email: email(name),
  addedAt: 1,
  acceptedAt
})
const teamOf = (...roles: string[]) => ({
  orgId: 'acme',
  ownerId: 'acct-maya',
  teamName: 'Acme',
  key: 'k',
  readAt: 1,
  people: NAMES.map((name, at) => ({
    accountId: `acct-${name}`,
    email: email(name),
    role: roles[at]
  }))
})
const saveTeam = (botIds: string[], ...roles: string[]) =>
  writeFileSync(
    join(root, 'roles.json'),
    JSON.stringify({ v: 1, teams: Object.fromEntries(botIds.map((id) => [id, teamOf(...roles)])) })
  )

/** Who has the bot, what they still have to hear, and whether a check of theirs runs. */
function standing(bots: BotController, botId: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only who has the bot is read.
  const runtime = { parts: { bots: { records: bots } } } as unknown as OrcaRuntimeService
  const { botPrecheckRefusal } = botAutomationServiceOptions(runtime)
  return NAMES.map((name) => {
    const person = { botId, accountId: `acct-${name}` }
    const bot = bots.list().find(({ id }) => id === botId)!
    const refusal = botPrecheckRefusal(bot, { home: person.accountId })
    return [
      personLevelsNews(bots.shareRoles.shareOf(person)),
      refusal?.startsWith('A Member’s') !== true
    ]
  })
}

it('tells who had full access through the team, and keeps their checks running', async () => {
  const { store, deps, bots } = start()
  const shares = [shareOf('ben', 1), shareOf('ola', 1), shareOf('lea', 1), shareOf('kim')]
  const gone = { deleting: { phase: 'preparing' as const, chats: [], paused: false } }
  const ids: string[] = []
  for (const name of ['Gone', 'Scout', 'Atlas']) {
    const bot = await bots.create({ name, agent: 'codex' })
    store.saveBot({ ...bot, shares, ...(name === 'Gone' ? gone : {}) })
    ids.push(bot.id)
  }
  saveTeam(ids, 'admin', 'owner', 'member', 'admin')

  const first = new BotController(deps)
  const save = vi.spyOn(store, 'flushPendingOrThrowAsync')
  const had = ['new', true]
  const hadNot = [undefined, false]
  // A check that is due before anything else.
  expect(standing(first, ids[1]!)).toEqual([had, had, hadNot, hadNot])
  expect(standing(first, ids[2]!)).toEqual([had, had, hadNot, hadNot])
  expect(save).toHaveBeenCalledTimes(1)
  expect(first.list().map(viewerLevelsNews)).toEqual([undefined, 'new', 'new'])

  // Who takes the bot only now lost nothing, also at a next start, whatever the team says of them by then.
  const kim = { botId: ids[1]!, accountId: 'acct-kim', shareId: 'team-k-kim' }
  await answerBotShare(first, { ...kim, answer: 'accepted' }, 2)
  saveTeam(ids, 'member', 'member', 'admin', 'admin')
  expect(standing(new BotController(deps), ids[1]!)).toEqual([had, had, hadNot, hadNot])
})
