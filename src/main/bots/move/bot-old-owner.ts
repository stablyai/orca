// Bots on this computer that belong to somebody who left the team, once an owner or admin of it has signed in
// here and said they take them over. Each rests until the cloud has given it to them and what Orca holds for its
// old owner is closed; one the cloud doesn't give stays its old owner's, and rests. Every state is on disk before
// anything follows from it, and `verdictOn` alone says what follows, from that and who is signed in now.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { BotMark, BotOldOwner } from '#shared/bots/move/bot-move'
import { botLinkOwners, withBotLinkOwner } from '#shared/bot-link-owners'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BotToolSignOutError } from '../tools/bot-tools-removal'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { BotControllerDependencies } from '../core/bot-controller'
import { persistBotStore, requireBotStore, type BotStore } from '../core/bot-controller-store'

export type TakeOverCloud = Pick<ConnectorCloud, 'call' | 'signedInAccount' | 'withConnection'>

const FIRST_WAIT_MS = 3_000
const LONGEST_WAIT_MS = 10 * 60_000
// With these the cloud has surely not given the bot. What passes by itself is asked again: the bot isn't at rest
// at the cloud yet, or this computer's new side isn't known there.
const NOT_YET = new Set(['not_yet', 'hello_required', 'team_not_active'])
// It says these before it looks whether it gave the bot already, so they settle nothing after a lost answer.
const SAID_FIRST = new Set(['not_found', 'invalid_request', 'team_not_active'])
const REFUSED = new Set([
  'not_found',
  'invalid_request',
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

/** `null`: nobody knows, so the cloud may have given it. `row`: as it was before this. */
async function askForBot(
  cloud: TakeOverCloud,
  botId: string,
  { accountId, orgId, moveId, phase }: BotOldOwner,
  mayAsk: () => boolean,
  selectTeam: BotControllerDependencies['selectTeam']
): Promise<{ mark?: string | undefined } | 'refused' | 'not yet' | 'not asked' | null> {
  const path = `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/take-overs/${moveId}`
  const body = { v: 1, orgId, ownerId: accountId }
  // The cloud takes it for a computer that has said hello as the new account.
  const result = await cloud.withConnection(
    // Somebody else may have signed in meanwhile, who never said so.
    async () => (mayAsk() ? await cloud.call(path, body, Taken, { method: 'PUT' }) : undefined),
    { temporary: true }
  )
  if (!result) {
    return 'not asked'
  }
  if (result.ok) {
    return result.value.state === 'taken' && result.value.here ? { mark: result.value.mark } : null
  }
  // A server from before this answers 404 without a reason.
  const error = result.error ?? (result.status === 404 ? 'not_found' : '')
  if (error === 'team_not_active' && mayAsk()) {
    // For the next try: choosing it at the sign-in may have failed, or been cut.
    await selectTeam?.(orgId).catch((failed: unknown) => {
      console.warn('[bots] could not choose the team of a bot that gets a new owner', failed)
    })
  }
  if (phase === 'asked' && SAID_FIRST.has(error)) {
    return null
  }
  return REFUSED.has(error) ? 'refused' : NOT_YET.has(error) ? 'not yet' : null
}

/** `go`: on with the hand-over. `back`: at work for its old owner again. `account`: who is signed in. */
function verdictOn({ phase, accountId, to }: BotOldOwner, account: string | null) {
  if (account === accountId && (phase === 'said' || phase === 'rests')) {
    return 'back'
  }
  return account === to && phase !== 'rests' ? 'go' : 'rest'
}

export function botOldOwners(
  deps: () => BotControllerDependencies,
  /** The bots queue: one change of a bot at a time. */
  queue: <T>(work: (store: BotStore) => Promise<T>) => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms).unref())
) {
  const lanes = new Map<string, Promise<void>>()
  /** The tool of a bot that the last try couldn't sign it out of. */
  const heldBy = new Map<string, string>()
  /** What a bot goes back to after a sign-in that never was. It counts from then on, also while it can't be saved. */
  const undone = new Map<string, { row: BotOldOwner; next: BotOldOwner | undefined }>()
  let round = 0
  // Those that run now decide what was said for them.
  let signingIn = 0
  const store = () => requireBotStore(deps().getStore())
  const rowOf = (botId: string) => store().parts.bots.getBotOfferRow('botOldOwner', botId)
  const counts = (botId: string) => {
    const undo = undone.get(botId)
    return undo ? undo.next : rowOf(botId)
  }
  const verdict = (row: BotOldOwner) =>
    signingIn > 0 ? 'rest' : verdictOn(row, deps().connectorCloud?.()?.signedInAccount() ?? null)

  /** Only from that state, and while `holds`. On disk, or all as it was. `given`: its links are the new owner's. */
  const save = (
    botId: string,
    { moveId, phase, to, accountId, name }: BotOldOwner,
    row?: BotOldOwner,
    { given, holds }: { given?: { mark?: BotMark | undefined }; holds?: () => boolean } = {}
  ) =>
    queue(async (saved): Promise<boolean> => {
      const { bots } = saved.parts
      const before = rowOf(botId)
      if (before?.moveId !== moveId || before.phase !== phase || holds?.() === false) {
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
          const pastOwners = [...(bot.pastOwners ?? []), { accountId, name, until: Date.now() }]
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

  const undo = async (botId: string) => {
    const it = undone.get(botId)
    if (it) {
      await save(botId, it.row, it.next)
      // A newer one may have come meanwhile.
      if (undone.get(botId) === it) {
        undone.delete(botId)
      }
    }
  }

  /** From now on it is at work here. */
  const release = async (botId: string, row: BotOldOwner, holds: () => boolean) => {
    if (await save(botId, row, undefined, { holds })) {
      heldBy.delete(botId)
      deps().notifyBotsWritten(false)
      deps().releaseHeldMail?.(botId)
    }
  }

  /** Whether it has to be tried again. */
  const step = async (botId: string): Promise<boolean> => {
    await undo(botId)
    let row = rowOf(botId)
    if (!row) {
      return false
    }
    const was = row
    const isGone = () => !store().parts.bots.hasBotId(botId)
    if (isGone() || verdict(row) === 'back') {
      await release(botId, row, () => isGone() || verdict(was) === 'back')
      return false
    }
    const cloud = deps().connectorCloud?.()
    // Looked at again after each wait.
    const mayGoOn = (now: BotOldOwner) => verdict(now) === 'go' && deps().sharingOn?.() === true
    if (!cloud || !mayGoOn(row)) {
      // Asked again as somebody signs in, or sharing is on.
      return false
    }
    if (row.phase !== 'given') {
      if (!row.named) {
        await save(botId, row, { ...row, phase: 'rests' })
        return false
      }
      // Before the cloud hears of it, whose answer can get lost.
      const asked = { ...row, phase: 'asked' as const }
      if (row.phase !== 'asked' && !(await save(botId, row, asked))) {
        return false
      }
      const answer = await askForBot(cloud, botId, row, () => mayGoOn(asked), deps().selectTeam)
      if (answer === null) {
        return true
      }
      if (typeof answer === 'string') {
        const phase = { refused: 'rests', 'not yet': 'said', 'not asked': row.phase } as const
        await save(botId, asked, { ...asked, phase: phase[answer] })
        return answer === 'not yet'
      }
      row = { ...asked, phase: 'given' }
      const mark = answer.mark ? { account: row.to, mark: answer.mark } : undefined
      if (!(await save(botId, asked, row, { given: { mark } }))) {
        return false
      }
    }
    const given = row
    const isTheirs = () => mayGoOn(given)
    const close = deps().closeOldOwner
    if (!close) {
      throw new Error('runtime_unavailable')
    }
    // One after the other: the last of two bots with the same tool signs out of it.
    await runKeyedSerializedOperation(lanes, 'close', async () => {
      if (isTheirs()) {
        await close(botId, given)
        await release(botId, given, isTheirs)
      }
    })
    return false
  }

  const settleOne = async (botId: string, mine: number) => {
    for (let ms = FIRST_WAIT_MS; mine === round; ms = Math.min(ms * 2, LONGEST_WAIT_MS)) {
      const again = await runKeyedSerializedOperation(lanes, botId, async () =>
        mine === round ? await step(botId) : false
      ).catch((error: unknown) => {
        console.warn('[bots] could not give a bot its new owner; trying again', error)
        heldBy.set(botId, error instanceof BotToolSignOutError ? error.tool : '')
        deps().notifyBotsWritten(false)
        return true
      })
      if (!again) {
        return
      }
      await wait(ms)
    }
  }

  /** At start, and whenever another account is signed in here. */
  const settle = (): void => {
    round += 1
    for (const [botId] of deps().getStore()?.parts.bots.getBotOldOwners() ?? []) {
      void settleOne(botId, round)
    }
  }

  return {
    of: (botId: string): BotOldOwner | undefined =>
      deps().getStore()?.parts.bots.getBotOfferRow('botOldOwner', botId),
    /** While it rests: whose it still is, or '' once the new owner has it and it isn't ready yet. */
    nameOf: (botId: string): string | undefined => {
      const rows = deps().getStore()?.parts.bots.getBotOldOwners() ?? []
      const row = rows.find(([id]) => id === botId)?.[1]
      return row?.phase === 'given' ? '' : row?.name
    },
    heldBy: (botId: string): string | undefined => heldBy.get(botId) || undefined,
    /** Whether the bot keeps `next` not from signing in: it waits for an answer about its new owner or has one,
     *  or they are who takes it, also as they come back before that is over. */
    letsIn: (botId: string, next?: string): boolean => {
      const row = deps().getStore() ? counts(botId) : undefined
      if (row?.phase !== 'said') {
        return row !== undefined
      }
      const isIn = () => deps().connectorCloud?.()?.signedInAccount() === next
      return next === undefined
        ? row.named
        : row.to === next && (row.named || signingIn > 0 || isIn())
    },
    /** Before the new owner `to` is signed in: the bots here rest. One whose earlier hand-over isn't over keeps
     *  that. The answer is called once that sign-in is over, with whether they are signed in. */
    begin: async (
      old: Pick<BotOldOwner, 'accountId' | 'name' | 'orgId' | 'orgName' | 'to'>,
      named: readonly string[]
    ): Promise<(isSignedIn: boolean) => Promise<void>> => {
      signingIn += 1
      const begun: { id: string; before: BotOldOwner | undefined; row: BotOldOwner }[] = []
      try {
        await queue(async (saved) => {
          const { bots } = saved.parts
          for (const bot of saved.getBots()) {
            const { id } = bot
            const before = counts(id)
            const isOver = before?.phase === 'said' || before?.phase === 'rests'
            // One with a third account's links keeps anybody else from signing in, as ever.
            const isTheirs = botLinkOwners(bot).every(
              (owner) => (owner ?? old.accountId) === old.accountId
            )
            if (isTheirs && (!before || (isOver && before.accountId === old.accountId))) {
              const isNamed = named.includes(id)
              const row = { ...old, named: isNamed, moveId: randomUUID(), phase: 'said' as const }
              begun.push({ id, before, row })
            }
          }
          try {
            begun.forEach(({ id, row }) => bots.saveBotOfferRow('botOldOwner', id, row))
            await persistBotStore(saved)
            begun.forEach(({ id }) => undone.delete(id))
          } catch (error) {
            begun.forEach(({ id, before }) => bots.saveBotOfferRow('botOldOwner', id, before))
            throw error
          }
        })
      } catch (error) {
        signingIn -= 1
        throw error
      }
      deps().notifyBotsWritten(false)
      return async (isSignedIn) => {
        try {
          // As it was before, or at rest without that yes: who is signed in then decides, as always.
          const over = isSignedIn ? [] : begun
          over.forEach(({ id, before, row }) => {
            undone.set(id, { row, next: before ?? { ...row, named: false } })
          })
          for (const { id } of over) {
            await undo(id).catch((error: unknown) => {
              console.warn('[bots] could not undo a yes yet; it does not count', error)
            })
          }
        } finally {
          signingIn -= 1
          settle()
        }
      }
    },
    settle
  }
}
