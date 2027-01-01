// The moves that this desktop drives, the same in every window. Read only while something shows them.
import { useSyncExternalStore } from 'react'
import type { BotMoveProgress, BotMoveRun, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ownBotHost } from '@/lib/bot-hosts'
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
  let ended = false
  let again: ReturnType<typeof setTimeout> | undefined
  const failed = () => {
    if (!ended) {
      again = setTimeout(start, LISTEN_AGAIN_MS)
    }
  }
  let stream: ReturnType<typeof subscribeRuntimeRpc> | undefined
  const start = () => {
    stream = subscribeRuntimeRpc(ownBotHost().target, 'botMove.watch', null, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this build's own runtime answers
      onEvent: (frame) => Array.isArray(frame) && !ended && publish(frame as BotMoveRun[]),
      onError: failed,
      onClose: failed
    })
    stream.catch(failed)
  }
  start()
  return () => {
    ended = true
    clearTimeout(again)
    void stream?.then(({ unsubscribe }) => unsubscribe()).catch(() => undefined)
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

/** `watched`: false where no computer can take a bot, so nothing is asked. */
export const useBotMoveRun = (botId: string | null, watched: boolean): BotMoveRun | undefined =>
  useSyncExternalStore(watched && botId ? subscribe : nothing, () =>
    watched ? runs.find((run) => run.botId === botId) : undefined
  )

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

/** Calls a move off, or puts away what one ended with. */
export const cancelBotMove = (botId: string): Promise<unknown> =>
  callRuntimeRpc(ownBotHost().target, 'botMove.cancel', { botId })
