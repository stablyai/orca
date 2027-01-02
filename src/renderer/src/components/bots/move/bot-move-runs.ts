// The moves that this desktop drives, the same in every window. Read only while something shows them.
import { useSyncExternalStore } from 'react'
import type { BotMoveProgress, BotMoveRun, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ownBotHost, type BotRef } from '@/lib/bot-hosts'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'

const LISTEN_AGAIN_MS = 2_000
const listeners = new Set<() => void>()
let runs: readonly BotMoveRun[] = []
let stop: (() => void) | null = null

function publish(next: readonly BotMoveRun[]): void {
  runs = next
  listeners.forEach((fn) => fn())
}

function listen(): () => void {
  let again: ReturnType<typeof setTimeout> | undefined
  let close = (): void => {}
  const start = () => {
    let isOver = false
    let stream: ReturnType<typeof subscribeRuntimeRpc> | undefined
    close = () => {
      isOver = true
      void stream?.then(({ unsubscribe }) => unsubscribe()).catch(() => undefined)
    }
    // A stream can fail and close too, and is replaced once.
    const failed = () => {
      if (!isOver) {
        close()
        again = setTimeout(start, LISTEN_AGAIN_MS)
      }
    }
    stream = subscribeRuntimeRpc(ownBotHost().target, 'botMove.watch', null, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers
      onEvent: (frame) => Array.isArray(frame) && !isOver && publish(frame as BotMoveRun[]),
      onError: failed,
      onClose: failed
    })
    stream.catch(failed)
  }
  start()
  return () => {
    clearTimeout(again)
    close()
  }
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  stop ??= listen()
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0) {
      stop?.()
      stop = null
      runs = []
    }
  }
}
const nothing = () => () => {}

/** The bot has the same id on both computers: a run is told at the one that has the bot. */
const isRunOf = ({ botId, from, to, progress }: BotMoveRun, bot: BotRef): boolean => {
  const at = 'result' in progress && progress.result === 'moved' ? to : from
  return (
    botId === bot.id && bot.hostId === (at ? toRuntimeExecutionHostId(at) : ownBotHost().hostId)
  )
}

/** `watched`: false where no computer can take a bot, so nothing is asked. */
export const useBotMoveRun = (bot: BotRef | null, watched: boolean): BotMoveRun | undefined =>
  useSyncExternalStore(watched && bot ? subscribe : nothing, () =>
    // The newest: an earlier one may still say what it left behind.
    watched && bot ? runs.findLast((run) => isRunOf(run, bot)) : undefined
  )

/** Whether this bot is on its way from the computer named. Never where no computer takes bots. */
export const isBotLeaving = (bot: BotRef): boolean =>
  runs.some((run) => 'phase' in run.progress && isRunOf(run, bot))

/** Resolves once the bot has moved or stays. It goes on when this window closes. */
export async function runBotMove(
  params: BotMoveStart
): Promise<Extract<BotMoveProgress, { result: string }>> {
  const { promise, resolve } = Promise.withResolvers<Extract<BotMoveProgress, { result: string }>>()
  const failed = () => resolve({ result: 'stayed', reason: 'invalid' })
  const stream = subscribeRuntimeRpc(ownBotHost().target, 'botMove.start', params, {
    onEvent: (frame) => {
      if (typeof frame === 'object' && frame !== null && 'result' in frame) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers
        resolve(frame as Extract<BotMoveProgress, { result: string }>)
      }
    },
    onError: failed,
    onClose: failed
  })
  stream.catch(failed)
  const result = await promise
  void stream.then(({ unsubscribe }) => unsubscribe()).catch(() => undefined)
  return result
}

/** Nobody can call it off while nobody knows who has the bot. */
export const canCancelBotMove = (progress: BotMoveProgress): boolean =>
  'phase' in progress && progress.phase !== 'unknown'

/** Calls a move off, or puts away what one ended with. */
export const cancelBotMove = ({ run }: BotMoveRun): Promise<unknown> =>
  callRuntimeRpc(ownBotHost().target, 'botMove.cancel', { run })
