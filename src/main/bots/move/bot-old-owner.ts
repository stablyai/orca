// Bots on this computer that belong to somebody who left the team, once an owner or admin of it has signed in
// here and said they take them over. Each rests until the cloud has given it to them and what Orca holds for its
// old owner is closed; one the cloud doesn't give stays its old owner's, and rests. Every state is on disk before
// anything follows from it, so a cut is finished at the next start.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BotOldOwner } from '#shared/bots/move/bot-move'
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
// What passes by itself: the bot isn't at rest at the cloud yet, or this computer's new side isn't known there.
const ASK_AGAIN = new Set(['not_yet', 'hello_required', 'unavailable', 'team_not_active'])

const Taken = lazyZodSchema(() =>
  z.object({ state: z.string(), here: z.boolean(), mark: z.string().optional() })
)

/** `null`: nobody knows yet, or it can't be had yet. */
async function askForBot(
  cloud: TakeOverCloud,
  botId: string,
  { accountId, orgId, moveId }: BotOldOwner
): Promise<{ mark?: string | undefined } | 'refused' | null> {
  const path = `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/take-overs/${moveId}`
  const body = { v: 1, orgId, ownerId: accountId }
  // The cloud takes it for a computer that has said hello as the new account.
  const result = await cloud.withConnection(
    () => cloud.call(path, body, Taken, { method: 'PUT' }),
    {
      temporary: true
    }
  )
  if (result.ok) {
    return result.value.state === 'taken' && result.value.here
      ? { mark: result.value.mark }
      : 'refused'
  }
  const { status, error } = result
  const isSure = status !== null && status < 500 && status !== 401 && status !== 429
  return isSure && !ASK_AGAIN.has(error ?? '') ? 'refused' : null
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

  /** From now on it is at work here. */
  const end = async (botId: string) => {
    await queue(async (saved) => {
      saved.parts.bots.saveBotOfferRow('botOldOwner', botId)
      await persistBotStore(saved)
    })
    deps().notifyBotsWritten(false)
    deps().releaseHeldMail?.(botId)
  }

  /** What the computer as a whole had of them, once somebody else is signed in, whatever the cloud then says:
   *  a bot made here meanwhile could use it. */
  const closeHost = (old: BotOldOwner) =>
    (closing ??= (async () => {
      await deps().closeForOldOwner?.(old)
      await queue(async (saved) => {
        for (const [id, row] of saved.parts.bots.getBotOldOwners()) {
          if (row.accountId === old.accountId) {
            saved.parts.bots.saveBotOfferRow('botOldOwner', id, { ...row, closed: true })
          }
        }
        await persistBotStore(saved)
      })
    })().finally(() => {
      closing = undefined
    }))

  const keepTaken = (botId: string, row: BotOldOwner, account: string, mark?: string) =>
    queue(async (saved) => {
      const { bots } = saved.parts
      const bot = saved.getBots().find(({ id }) => id === botId)
      bots.saveBotOfferRow('botOldOwner', botId, { ...row, closed: true, taken: true })
      if (mark) {
        bots.saveBotOfferRow('botMark', botId, { account, mark })
      }
      if (bot) {
        saved.saveBot(withBotLinkOwner(bot, account))
      }
      await persistBotStore(saved)
    })

  /** Whether it has to be tried again. */
  const step = async (botId: string): Promise<boolean> => {
    let row = rowOf(botId)
    if (!row) {
      return false
    }
    if (!store().parts.bots.hasBotId(botId)) {
      await end(botId)
      return false
    }
    if (!row.taken) {
      const cloud = deps().connectorCloud?.()
      const account = cloud?.signedInAccount()
      if (account === row.accountId) {
        await end(botId)
        return false
      }
      if (!account || !cloud?.withConnection) {
        // Asked again as somebody signs in.
        return false
      }
      if (!row.closed) {
        await closeHost(row)
        row = rowOf(botId) ?? row
      }
      const { call, signedInAccount, withConnection } = cloud
      const answer = await askForBot(
        {
          call: call.bind(cloud),
          signedInAccount,
          withConnection: withConnection.bind(cloud)
        },
        botId,
        row
      )
      if (answer === null || answer === 'refused' || cloud.signedInAccount() !== account) {
        return answer === null
      }
      await keepTaken(botId, row, account, answer.mark)
    }
    const account = deps().connectorCloud?.()?.signedInAccount()
    if (!account || account === row.accountId) {
      return false
    }
    await deps().closeBotForOldOwner?.(botId, row, account)
    await end(botId)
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
    /** Before the new owner is signed in: every bot here rests as its old owner's. The answer takes that back. */
    begin: async (
      old: Pick<BotOldOwner, 'accountId' | 'name' | 'orgId'>
    ): Promise<() => Promise<void>> => {
      const at = Date.now()
      const begun = await queue(async (saved) => {
        const ids = saved.getBots().flatMap(({ id }) => {
          const row = rowOf(id)
          // One asked for before goes on under its id: the cloud may have given it already.
          const same = row?.accountId === old.accountId && row.orgId === old.orgId
          return row?.taken || same ? [] : [id]
        })
        for (const id of ids) {
          const row = { ...old, at, moveId: randomUUID() }
          saved.parts.bots.saveBotOfferRow('botOldOwner', id, row)
        }
        await persistBotStore(saved)
        return ids
      })
      return async () => {
        for (const id of begun) {
          await end(id)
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
