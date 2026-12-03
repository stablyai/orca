import type { Bot } from '../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type {
  BotRemoteOfferCreateParams,
  BotRemoteOfferReceipt,
  BotRemoteOfferReservation
} from '../../shared/rpc-contract/bot-remote-offer-params'
import type { BotOrigin } from './bot-controller'
import type { BotOfferStore } from './bot-controller-store'
import {
  botOfferDestinationKey,
  readBotOfferDestination,
  writeBotOfferDestination
} from './bot-remote-offer-journal'

type Dependencies = {
  queue: <T>(work: (store: BotOfferStore) => Promise<T> | T) => Promise<T>
  makeBot: (
    store: BotOfferStore,
    create: BotRemoteOfferCreateParams,
    origin?: BotOrigin
  ) => Promise<Bot>
  deleteBot: (botId: string) => Promise<unknown>
  notify: () => void
}

export function botRemoteOfferCreation(deps: Dependencies) {
  const operations = new Map<string, Promise<void>>()
  const kickingOff = new Set<string>()

  const inspect = (store: BotOfferStore, reservation: BotRemoteOfferReservation) => {
    const entry = readBotOfferDestination(store, reservation)
    const bot =
      entry && entry.state !== 'abandoned'
        ? store.getBotsIncludingPending().find(({ id }) => entry.botId === id)
        : undefined
    return { entry, bot }
  }

  const receipt = ({ entry, bot }: ReturnType<typeof inspect>): BotRemoteOfferReceipt | null => {
    if (entry?.state === 'created') {
      return {
        reservation: entry.reservation,
        result: { state: bot ? 'created' : 'deleted', botId: entry.botId }
      }
    }
    return entry?.state === 'abandoned'
      ? { reservation: entry.reservation, result: { state: 'abandoned' } }
      : null
  }

  const withOffer = <T>(reservation: BotRemoteOfferReservation, work: () => Promise<T>) =>
    runKeyedSerializedOperation(operations, botOfferDestinationKey(reservation), work)

  const abandon = async (reservation: BotRemoteOfferReservation) => {
    const state = await deps.queue((store) => {
      const current = inspect(store, reservation)
      if (current.bot && current.entry?.state !== 'created') {
        writeBotOfferDestination(store, {
          reservation,
          state: 'rollingBack',
          botId: current.bot.id
        })
        return { botId: current.bot.id }
      }
      const settled = receipt(current)
      if (settled) {
        return { settled }
      }
      writeBotOfferDestination(store, { reservation, state: 'abandoned' })
      return { settled: { reservation, result: { state: 'abandoned' } } as const }
    })
    if (state.settled) {
      return state.settled
    }
    await deps.deleteBot(state.botId)
    return deps.queue((store): BotRemoteOfferReceipt => {
      writeBotOfferDestination(store, { reservation, state: 'abandoned' })
      return { reservation, result: { state: 'abandoned' } }
    })
  }

  const resumeKickoff = (
    { entry, bot }: ReturnType<typeof inspect>,
    send: (bot: Bot) => Promise<unknown>
  ): void => {
    if (entry?.state !== 'created' || !entry.kickoffPending || !bot || kickingOff.has(bot.id)) {
      return
    }
    kickingOff.add(bot.id)
    void send(bot)
      .then(() =>
        deps.queue((store) => {
          writeBotOfferDestination(store, {
            reservation: entry.reservation,
            state: 'created',
            botId: bot.id
          })
        })
      )
      .catch((error: unknown) => console.warn('[bots] first-run kickoff failed:', error))
      .finally(() => kickingOff.delete(bot.id))
  }

  return {
    create: (
      reservation: BotRemoteOfferReservation,
      prepare: () => {
        create: BotRemoteOfferCreateParams
        origin?: BotOrigin
        install?: (bot: Bot) => Promise<Bot>
      },
      send: (bot: Bot) => Promise<unknown>
    ) =>
      withOffer(reservation, async () => {
        const current = await deps.queue((store) => inspect(store, reservation))
        const settled = receipt(current)
        if (settled) {
          resumeKickoff(current, send)
          return settled
        }
        if (current.entry?.state === 'rollingBack' || (current.entry && !current.bot)) {
          return abandon(reservation)
        }
        const { create, origin, install } = prepare()
        const bot =
          current.bot ??
          (await deps.queue(async (store) => {
            const made: Bot = {
              ...(await deps.makeBot(store, create, origin)),
              paused: true,
              offerInstallPending: true
            }
            store.saveBot(made)
            writeBotOfferDestination(store, { reservation, state: 'installing', botId: made.id })
            return made
          }))
        try {
          await install?.(bot)
        } catch (error) {
          await abandon(reservation)
          throw error
        }
        const completed = await deps.queue((store) => {
          const { bot: latest } = inspect(store, reservation)
          if (!latest) {
            throw new Error('The bot was removed before the offer finished.')
          }
          const { offerInstallPending: _pending, ...draft } = latest
          const ready = { ...draft, paused: false }
          const entry = {
            reservation,
            state: 'created',
            botId: ready.id,
            kickoffPending: true
          } as const
          store.saveBot(ready)
          writeBotOfferDestination(store, entry)
          return { entry, bot: ready }
        })
        deps.notify()
        resumeKickoff(completed, send)
        return receipt(completed)!
      }),
    lookup: (reservation: BotRemoteOfferReservation, send: (bot: Bot) => Promise<unknown>) =>
      withOffer(reservation, async () => {
        const current = await deps.queue((store) => inspect(store, reservation))
        resumeKickoff(current, send)
        return receipt(current)
      }),
    abandon: (reservation: BotRemoteOfferReservation) =>
      withOffer(reservation, () => abandon(reservation))
  }
}
