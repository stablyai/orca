// Bots on this computer that belong to somebody who left the team, once an owner or admin of it has signed in
// here and said they take them over. Each rests until the cloud has given it to them and what Orca holds for its
// old owner is closed; one the cloud doesn't give stays its old owner's, and rests. Every state is on disk before
// anything follows from it, so a cut is finished at the next start, for whoever said so and nobody else.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BotMark, BotOldOwner } from '#shared/bots/move/bot-move'
import { withBotLinkOwner } from '#shared/bot-link-owners'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'

export type TakeOverCloud = Pick<ConnectorCloud, 'call' | 'signedInAccount' | 'withConnection'>

const FIRST_WAIT_MS = 3_000
const LONGEST_WAIT_MS = 10 * 60_000
// With these the cloud has surely not given the bot. What passes by itself is asked again: the bot isn't at rest
// at the cloud yet, or this computer's new side isn't known there.
const NOT_YET = new Set(['not_yet', 'hello_required'])
const REFUSED = new Set([
  'not_admin',
  'not_on_team',
  'owner_on_team',
  'other_computer',
  'not_offered',
  'elsewhere',
  'own_app',
  'rules_clash'
])

const Taken = lazyZodSchema(() =>
  z.object({ state: z.string(), here: z.boolean(), mark: z.string().optional() })
)

/** `null`: nobody knows, so the cloud may have given it. */
async function askForBot(
  cloud: TakeOverCloud,
  botId: string,
  { accountId, orgId, moveId, to }: BotOldOwner
): Promise<{ mark?: string | undefined } | 'refused' | 'not yet' | 'not asked' | null> {
  const path = `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/take-overs/${moveId}`
  const body = { v: 1, orgId, ownerId: accountId }
  // The cloud takes it for a computer that has said hello as the new account.
  const result = await cloud.withConnection(
    // Somebody else may have signed in meanwhile, who never said so.
    async () =>
      cloud.signedInAccount() === to
        ? await cloud.call(path, body, Taken, { method: 'PUT' })
        : undefined,
    { temporary: true }
  )
  if (!result) {
    return 'not asked'
  }
  if (result.ok) {
    return result.value.state === 'taken' && result.value.here ? { mark: result.value.mark } : null
  }
  const error = result.error ?? ''
  return REFUSED.has(error) ? 'refused' : NOT_YET.has(error) ? 'not yet' : null
}

export function botOldOwners(
  deps: () => BotControllerDependencies,
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms).unref())
) {
  const lanes = new Map<string, Promise<void>>()
  let round = 0
  let closing: Promise<void> | undefined
  const store = () => requireBotStore(deps().getStore())
  const rowOf = (botId: string) => store().parts.bots.getBotOfferRow('botOldOwner', botId)

  /** Only where that hand-over still stands. On disk, or all as it was. `given`: its links are the new owner's. */
  const save = (
    botId: string,
    { moveId, to, accountId, name, at }: BotOldOwner,
    row?: BotOldOwner,
    given?: { mark?: BotMark | undefined }
  ) =>
    queue(async (saved): Promise<boolean> => {
      const { bots } = saved.parts
      const before = rowOf(botId)
      if (before?.moveId !== moveId) {
        return false
      }
      const bot = given && saved.getBots().find(({ id }) => id === botId)
      const mark = bots.getBotOfferRow('botMark', botId)
      try {
        bots.saveBotOfferRow('botOldOwner', botId, row)
        if (given?.mark) {
          bots.saveBotOfferRow('botMark', botId, given.mark)
        }
        if (bot) {
          const pastOwners = [...(bot.pastOwners ?? []), { accountId, name, until: at }]
          saved.saveBot({ ...withBotLinkOwner(bot, to), pastOwners })
        }
        await persistBotStore(saved)
      } catch (error) {
        bots.saveBotOfferRow('botOldOwner', botId, before)
        if (given?.mark) {
          bots.saveBotOfferRow('botMark', botId, mark)
        }
        if (bot) {
          saved.saveBot(bot)
        }
        throw error
      }
      return true
    })

  /** From now on it is at work here. */
  const end = async (botId: string, row: BotOldOwner) => {
    if (await save(botId, row)) {
      deps().notifyBotsWritten(false)
      deps().releaseHeldMail?.(botId)
    }
  }

  /** What the computer as a whole had of them, once somebody else is signed in, whatever the cloud then says:
   *  a bot made here meanwhile could use it. */
  const closeHost = (old: BotOldOwner) =>
    (closing ??= (async () => {
      const close = deps().closeForOldOwner
      if (!close) {
        throw new Error('runtime_unavailable')
      }
      await close(old)
      for (const [id, row] of store().parts.bots.getBotOldOwners()) {
        if (row.accountId === old.accountId && row.at <= old.at) {
          await save(id, row, { ...row, closed: true })
        }
      }
    })().finally(() => {
      closing = undefined
    }))

  /** Whether it has to be tried again. */
  const step = async (botId: string): Promise<boolean> => {
    let row = rowOf(botId)
    if (!row) {
      return false
    }
    const cloud = deps().connectorCloud?.()
    const account = cloud?.signedInAccount()
    const isBack = account === row.accountId && !row.taken && !row.asked
    if (isBack || !store().parts.bots.hasBotId(botId)) {
      await end(botId, row)
      return false
    }
    if (account !== row.to || !cloud?.withConnection) {
      // Asked again as they sign in. Nobody else said that they take it.
      return false
    }
    if (!row.taken) {
      if (!row.closed) {
        await closeHost(row)
        row = rowOf(botId) ?? row
      }
      // Before the cloud hears of it, whose answer can get lost.
      const asked = { ...row, asked: true as const }
      if (!row.asked && !(await save(botId, row, asked))) {
        return false
      }
      const { call, signedInAccount, withConnection } = cloud
      const reached = {
        call: call.bind(cloud),
        signedInAccount,
        withConnection: withConnection.bind(cloud)
      }
      const answer = await askForBot(reached, botId, asked)
      if (answer === null) {
        return true
      }
      if (answer === 'not asked') {
        await save(botId, asked, row)
        return false
      }
      if (answer === 'refused' || answer === 'not yet') {
        const { asked: _asked, ...unasked } = asked
        await save(botId, asked, unasked)
        return answer === 'not yet'
      }
      row = { ...asked, taken: true }
      const mark = answer.mark ? { account: row.to, mark: answer.mark } : undefined
      if (!(await save(botId, row, row, { mark }))) {
        return false
      }
    }
    if (deps().connectorCloud?.()?.signedInAccount() !== row.to) {
      return false
    }
    const close = deps().closeBotForOldOwner
    if (!close) {
      throw new Error('runtime_unavailable')
    }
    await close(botId, row, row.to)
    await end(botId, row)
    return false
  }

  const settleOne = async (botId: string, mine: number) => {
    for (let ms = FIRST_WAIT_MS; mine === round; ms = Math.min(ms * 2, LONGEST_WAIT_MS)) {
      const again = await runKeyedSerializedOperation(lanes, botId, async () =>
        mine === round ? await step(botId) : false
      ).catch((error: unknown) => {
        console.warn('[bots] could not give a bot its new owner; trying again', error)
        return true
      })
      if (!again) {
        return
      }
      await wait(ms)
    }
  }

  return {
    of: (botId: string): BotOldOwner | undefined =>
      deps().getStore()?.parts.bots.getBotOfferRow('botOldOwner', botId),
    /** Before the new owner `to` is signed in: the bots here rest as their old owner's. One whose earlier
     *  hand-over isn't over keeps that. The answer takes this back. */
    begin: async (
      old: Pick<BotOldOwner, 'accountId' | 'name' | 'orgId' | 'to'>
    ): Promise<() => Promise<void>> => {
      const at = Date.now()
      const begun = await queue(async (saved) => {
        const { bots } = saved.parts
        const rows = saved.getBots().flatMap(({ id }) => {
          const before = rowOf(id)
          const isOver = !before?.asked && !before?.taken
          return !before || (isOver && before.accountId === old.accountId) ? [{ id, before }] : []
        })
        if (rows.length === 0) {
          return []
        }
        const made = rows.map((one) => ({ ...one, row: { ...old, at, moveId: randomUUID() } }))
        try {
          made.forEach(({ id, row }) => bots.saveBotOfferRow('botOldOwner', id, row))
          await persistBotStore(saved)
        } catch (error) {
          made.forEach(({ id, before }) => bots.saveBotOfferRow('botOldOwner', id, before))
          throw error
        }
        return made
      })
      deps().notifyBotsWritten(false)
      return async () => {
        for (const { id, row, before } of begun) {
          await (before ? save(id, row, before) : end(id, row))
        }
      }
    },
    /** At start, and whenever another account is signed in here. */
    settle: (): void => {
      round += 1
      for (const [botId] of deps().getStore()?.parts.bots.getBotOldOwners() ?? []) {
        void settleOne(botId, round)
      }
    }
  }
}
