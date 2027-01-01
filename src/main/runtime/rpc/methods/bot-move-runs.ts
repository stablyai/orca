// The moves that this desktop drives, as all of its windows show them. One that ended with something to say stays
// until a person has dealt with it.
import type { BotMoveProgress, BotMoveRun, BotMoveStart } from '#shared/rpc-contract/bot-move-start'

const runs = new Map<string, BotMoveRun>()
const watchers = new Set<(runs: BotMoveRun[]) => void>()
const publish = () => watchers.forEach((tell) => tell([...runs.values()]))

export function showBotMove(params: BotMoveStart, progress: BotMoveProgress): void {
  const isDone =
    'result' in progress && (progress.result === 'moved' || progress.reason === 'cancelled')
  if (isDone) {
    runs.delete(params.botId)
  } else {
    runs.set(params.botId, { ...params, progress })
  }
  publish()
}

export function hideBotMove(botId: string): void {
  if (runs.delete(botId)) {
    publish()
  }
}

/** Tells every change until `signal` ends it. */
export function watchBotMoves(
  tell: (runs: BotMoveRun[]) => void,
  signal: AbortSignal
): Promise<void> {
  return new Promise((done) => {
    const stop = () => {
      watchers.delete(tell)
      done()
    }
    if (signal.aborted) {
      return done()
    }
    watchers.add(tell)
    signal.addEventListener('abort', stop, { once: true })
    tell([...runs.values()])
  })
}
