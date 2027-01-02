import { mkdirSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import type { BotMoveOffered } from '#shared/rpc-contract/bot-move-start'
import type { RpcContext } from '../../runtime/rpc/core'
import { mayStepOffered } from '../../runtime/rpc/methods/bot-move-offered'
import { BOT_ID, input, move, start } from './bot-arrival.test-fixture'

vi.mock('../chats/bot-session-tabs', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  botOfSession: (_bots: unknown, sessionId: string) => ({ id: sessionId.split('/')[0] })
}))

const ACME = 'org_acme'
const INSTALLATION = move.installationId

// Else somebody reads a bot that isn't offered to them, or goes on reading it once it no longer is.
it('opens the bot’s computer to the one person of its open offer, for that bot and its move alone', async () => {
  const sent: string[] = []
  const here = start()
  const cloud = here.deps.connectorCloud()
  const answers = vi.fn(
    async (path: string, _body: unknown, _schema: unknown, how?: object): Promise<object> => {
      sent.push(`${Reflect.get(how ?? {}, 'method')} ${path.split('/').slice(3, 5).join('/')}`)
      return { ok: true, value: { state: 'offered' } }
    }
  )
  Object.assign(cloud!, { call: answers })
  const bot = await here.bots.create({ name: 'Scout', agent: 'claude' })
  const other = await here.bots.create({ name: 'Ledger', agent: 'claude' })
  const { ownerOffers } = here.bots
  expect(
    await ownerOffers.make(bot.id, {
      orgId: ACME,
      to: 'lea',
      installationId: INSTALLATION
    })
  ).toBeNull()
  const { offerId } = ownerOffers.of(bot.id)!
  const taker = { account: 'lea', offerId, orgId: ACME, ownerName: 'Ada', computer: 'Office Mac' }
  const its = { ...move, botId: bot.id, taker }
  const ctx = (who: object = {}) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only who asks and the bots' records
    ({
      callerScope: { kind: 'bot-share', botId: bot.id, accountId: 'lea', ...who },
      runtime: { parts: { bots: { records: here.bots } } }
    }) as unknown as RpcContext
  const may = (call: BotMoveOffered['call'], who: object = {}, offer = offerId) =>
    mayStepOffered(ctx(who), { botId: bot.id, offerId: offer, call })
  const step = (params: Extract<BotMoveOffered['call'], { method: 'botMove.step' }>['params']) =>
    ({ method: 'botMove.step', params }) as const
  const look = step({ action: 'look', installationId: INSTALLATION, botId: bot.id })
  const pack = (sessionId: string, project: string | null = null): BotMoveOffered['call'] => ({
    method: 'chatMove.transfer',
    params: {
      installationId: INSTALLATION,
      id: move.moveId,
      step: { action: 'pack', sessionId, botMove: move.moveId, project, held: [] }
    }
  })
  const stop = {
    method: 'chatMove.step',
    params: {
      action: 'stop',
      confirm: true,
      sessionId: `${bot.id}/one`,
      botMove: move.moveId,
      installationId: INSTALLATION,
      targetInstallationId: move.targetInstallationId,
      targetSessionId: move.moveId
    }
  } as const

  expect(may(look)).toBe(true)
  expect(may(step({ action: 'compare', move: its }))).toBe(true)
  expect(may(pack(`${bot.id}/one`))).toBe(true)
  expect([
    may(look, { accountId: 'ben' }),
    may(look, { kind: 'runtime-paired' }),
    may(look, { viewedBy: 'owner' }),
    may(look, { botId: other.id }),
    may(look, {}, move.moveId),
    may(step({ action: 'look', installationId: INSTALLATION, botId: other.id })),
    may(step({ action: 'open', move: { ...its, botId: other.id } })),
    may(step({ action: 'open', move: { ...its, taker: { ...taker, account: 'ben' } } })),
    may(step({ action: 'open', move: { ...its, taker: undefined } })),
    may(step({ action: 'open', move: { ...its, taker: { ...taker, orgId: 'org_other' } } })),
    may(step({ action: 'open', move: { ...its, installationId: move.targetInstallationId } })),
    may(step({ action: 'look', installationId: move.targetInstallationId, botId: bot.id })),
    may(step({ action: 'hand-over', move: its, key: 'k' })),
    may(step({ action: 'take', move: its })),
    may(pack(`${other.id}/one`)),
    may(pack(`${bot.id}/one`, 'github.com/acme/app')),
    // No chat is stopped before the bot itself rests for this move.
    may(stop)
  ]).toEqual(Array.from({ length: 17 }, () => false))

  here.store.parts.bots.saveBotOfferRow('botDeparture', bot.id, { move: its, state: 'locked' })
  expect(may(stop)).toBe(true)
  const elsewhere = { ...stop.params, targetInstallationId: INSTALLATION }
  expect(may({ ...stop, params: elsewhere })).toBe(false)
  // It got another owner here, who offered it to nobody.
  here.store.parts.bots.saveBotOfferRow('botOldOwner', bot.id, {
    accountId: 'ada',
    name: 'Ada',
    orgId: ACME,
    to: 'ben',
    named: true,
    moveId: move.moveId,
    phase: 'given'
  })
  expect(may(look)).toBe(false)
  here.store.parts.bots.saveBotOfferRow('botOldOwner', bot.id)
  // Taken back in the middle, also while the cloud can't be reached.
  answers.mockImplementation(async () => ({ ok: false, status: null, error: null }))
  await ownerOffers.end(bot.id)
  expect([may(look), may(stop), ownerOffers.of(bot.id)]).toEqual([false, false, undefined])
  expect(here.bots.departures.moveOf(bot.id)).toBeUndefined()
  expect(here.store.parts.bots.getBotOwnerOffers()).toHaveLength(1)
  // Else the cloud would never hear that the first one ended.
  const next = { orgId: ACME, to: 'lea', installationId: INSTALLATION }
  expect(await ownerOffers.make(bot.id, next)).toBe('unreachable')
  expect(here.store.parts.bots.getBotOfferRow('botOwnerOffer', bot.id)?.offerId).toBe(offerId)
  // What was packed for it is still dropped.
  const release = { action: 'release' } as const
  const drop = { installationId: INSTALLATION, id: move.moveId, step: release }
  expect(may({ method: 'chatMove.transfer', params: drop })).toBe(true)
  // Asked as somebody else, the cloud doesn't know it, and it would stay open there.
  answers.mockImplementation(async () => ({ ok: false, status: 404, error: 'unknown_offer' }))
  Object.assign(cloud!, { signedInAccount: () => 'ben' })
  await ownerOffers.settle()
  expect(here.store.parts.bots.getBotOwnerOffers()).toHaveLength(1)
  Object.assign(cloud!, { signedInAccount: () => 'ada' })
  await ownerOffers.settle()
  expect(here.store.parts.bots.getBotOwnerOffers()).toEqual([])
  expect(sent).toEqual([`PUT bot-offers/ada`])

  // Two windows ask at once, and neither knew of the other's offer.
  const open = new Set<string>()
  answers.mockImplementation(async (path, _body, _schema, how) => {
    const id = path.split('/').at(-1)!
    await (Reflect.get(how ?? {}, 'method') === 'PUT' ? open.add(id) : open.delete(id))
    return { ok: true, value: { state: 'offered' } }
  })
  expect(
    await Promise.all([ownerOffers.make(bot.id, next), ownerOffers.make(bot.id, next)])
  ).toEqual([null, 'changed'])
  expect([...open]).toEqual([ownerOffers.of(bot.id)?.offerId])
  // Taken back while it is still being sent.
  const sending = Promise.withResolvers<void>()
  answers.mockImplementation(async (_path, _body, _schema, how) => {
    await (Reflect.get(how ?? {}, 'method') === 'PUT' && sending.promise)
    return { ok: true, value: { state: 'offered' } }
  })
  const before = ownerOffers.of(bot.id)?.offerId
  const late = ownerOffers.make(bot.id, next, before)
  await vi.waitFor(() => expect([undefined, before]).not.toContain(ownerOffers.of(bot.id)?.offerId))
  await ownerOffers.end(bot.id)
  sending.resolve()
  expect(await late).toBe('taken_back')
  expect(await ownerOffers.make(bot.id, next)).toBeNull()
  // Its owner reads who said no, until they ask again.
  const last = ownerOffers.of(bot.id)!
  await ownerOffers.decline(bot.id, before!)
  await ownerOffers.end(bot.id, before)
  // A no to an older one leaves it.
  expect(ownerOffers.standing(bot.id)).toMatchObject({ offer: last, declined: undefined })
  await ownerOffers.decline(bot.id, last.offerId)
  expect(ownerOffers.standing(bot.id)).toMatchObject({ offer: undefined, declined: 'lea' })
  await ownerOffers.make(bot.id, next)
  expect(ownerOffers.standing(bot.id).declined).toBeUndefined()
  // Without a team, or a cloud that can: nobody is asked, and its owner can still take back what is open.
  Object.assign(here.deps, { offersOwners: () => true, hasTeam: () => false })
  expect(ownerOffers.standing(bot.id)).toMatchObject({ canAsk: false, canAnswer: true })
  Object.assign(here.deps, { offersOwners: () => false, hasTeam: () => true })
  const off = ownerOffers.standing(bot.id)
  expect([off.canAsk, off.canAnswer, off.offer?.to]).toEqual([false, false, 'lea'])
  // It got another owner here, who can't end the offer of the old one.
  Object.assign(cloud!, { signedInAccount: () => 'ben' })
  await ownerOffers.forget(bot.id)
  expect(here.store.parts.bots.getBotOwnerOffers()).toEqual([])
})

const offered = {
  ...move,
  account: 'maya',
  taker: {
    account: 'ada',
    offerId: '9b6f2c9e-7d1f-4a58-8a0e-1f4f0f7e5d21',
    orgId: ACME,
    orgName: 'Acme',
    ownerName: 'Maya Lind',
    computer: 'Office Mac'
  }
}

// It would work as its old owner for the new one, or be on two computers.
it('comes as its new owner’s and rests until it is theirs in everything', async () => {
  let answer: { state: string; here: boolean } | { error: string } | null = { error: 'not_yet' }
  const here = start(() => answer)
  await here.arrivals.arrive(offered, input)
  await here.arrivals.keepHome(offered, 1, async (folder) => {
    mkdirSync(folder)
  })
  expect(await here.arrivals.take(offered)).toEqual({ refused: 'not_yet' })
  expect(here.live()).toEqual([])
  // Somebody else signs in while it waits for the connection, and is refused. The copy stays for its new owner.
  const cloud = here.deps.connectorCloud()!
  const { withConnection } = cloud
  answer = { error: 'not_offered' }
  Object.assign(cloud, {
    withConnection: (run: () => Promise<unknown>) => {
      Object.assign(cloud, { signedInAccount: () => 'ben' })
      return run()
    }
  })
  await here.arrivals.take(offered)
  Object.assign(cloud, { withConnection, signedInAccount: () => 'ada' })
  answer = { state: 'taken', here: true }
  expect(await here.arrivals.take(offered)).toBe('arrived')
  expect(here.live()).toEqual([[BOT_ID, 'Scout']])
  expect(here.bots.list()[0]?.pastOwners).toMatchObject([
    { accountId: 'maya', name: 'Maya Lind', gh: null, computer: 'Office Mac' }
  ])
  expect(here.bots.departures.leaving()).toEqual(new Set([BOT_ID]))
  expect(here.bots.oldOwners.of(BOT_ID)).toMatchObject({ accountId: 'maya', to: 'ada' })
})

it('never comes once its offer is over', async () => {
  const here = start(() => ({ error: 'not_offered' }))
  await here.arrivals.arrive(offered, input)
  await here.arrivals.keepHome(offered, 1, async (folder) => {
    mkdirSync(folder)
  })
  expect(await here.arrivals.take(offered)).toBe('cancelled')
  expect(here.live()).toEqual([])
})
