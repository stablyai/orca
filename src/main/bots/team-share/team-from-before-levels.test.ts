// A team saved by a version without levels, at the first start with them. What this catches is the
// checks of a team's admins ending without a word, and somebody let in only now taken for one of them.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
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

// Within the hour that a read of a team counts.
const NOW = Date.UTC(2027, 0, 1)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  return () => vi.useRealTimers()
})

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
  readAt: NOW,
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

/** Who has the bot, what they still have to hear, and why a check of theirs may not run. */
function standing(bots: BotController, botId: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only who has the bot is read.
  const runtime = { parts: { bots: { records: bots } } } as unknown as OrcaRuntimeService
  const { botPrecheckRefusal } = botAutomationServiceOptions(runtime)
  return NAMES.map((name) => {
    const person = { botId, accountId: `acct-${name}` }
    const bot = bots.list().find(({ id }) => id === botId)!
    const refusal = botPrecheckRefusal(bot, { home: person.accountId })
    return [personLevelsNews(bots.shareRoles.shareOf(person)), refusal]
  })
}

const had = ['new', null]
const hadNot = [undefined, 'A Member’s automation may not run a check command.']

/** This computer as the version before levels left it. */
async function before(...names: string[]) {
  const { store, deps, bots } = start()
  const shares = [shareOf('ben', 1), shareOf('ola', 1), shareOf('lea', 1), shareOf('kim')]
  const ids: string[] = []
  for (const name of names) {
    const bot = await bots.create({ name, agent: 'codex' })
    store.saveBot({ ...bot, shares })
    ids.push(bot.id)
  }
  saveTeam(ids, 'admin', 'owner', 'member', 'admin')
  return { store, deps, ids }
}

it('tells who had full access through the team, and keeps their checks running', async () => {
  const { store, deps, ids } = await before('Scout', 'Atlas')
  const first = new BotController(deps)
  const save = vi.spyOn(store, 'flushPendingOrThrowAsync')
  // A check that is due before anything else.
  expect(ids.map((id) => standing(first, id))).toEqual(ids.map(() => [had, had, hadNot, hadNot]))
  expect(save).toHaveBeenCalledTimes(1)
  expect(first.list().map(viewerLevelsNews)).toEqual(['new', 'new'])

  // Who takes the bot only now lost nothing, also at a next start, whatever the team says of them by then.
  const kim = { botId: ids[0]!, accountId: 'acct-kim', shareId: 'team-k-kim' }
  await answerBotShare(first, { ...kim, answer: 'accepted' }, 2)
  saveTeam(ids, 'member', 'member', 'admin', 'admin')
  expect(standing(new BotController(deps), ids[0]!)).toEqual([had, had, hadNot, hadNot])
})

it('keeps what it settled when a change of the bot is under way', async () => {
  const { deps, ids } = await before('Scout')
  const id = ids[0]!
  const bots = new BotController(deps)
  const { writeText } = deps.filesystem
  let during: unknown
  deps.filesystem.writeText = async (...file) => {
    during ??= standing(bots, id)
    return writeText(...file)
  }
  await bots.update(id, { name: 'Ranger' })
  // Its turn in the queue has come once a later one has.
  await bots.update(id, () => null)
  expect([during, standing(bots, id)]).toEqual([
    [had, had, hadNot, hadNot],
    [had, had, hadNot, hadNot]
  ])
})

it('goes on when nobody can be told of it', async () => {
  const { deps, ids } = await before('Scout')
  const bots = new BotController(deps)
  deps.notifyBotsWritten = () => {
    deps.notifyBotsWritten = () => {}
    throw new Error('nobody is there')
  }
  expect(standing(bots, ids[0]!)).toEqual([had, had, hadNot, hadNot])
  await bots.shareRoles.saveTeams(new Map([[ids[0]!, null]]))
  expect(bots.shareRoles.teamOf(ids[0]!)).toBeUndefined()
})
