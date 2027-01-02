// The moves that this desktop drives, as all of its windows show them. One that ended with something to say stays
// until a person has dealt with it.
import type { BotMoveProgress, BotMoveRun } from '#shared/rpc-contract/bot-move-start'

const runs = new Map<string, BotMoveRun>()
const watchers = new Set<(runs: BotMoveRun[]) => void>()
const publish = () => watchers.forEach((tell) => tell([...runs.values()]))

/** The bot is where the person wanted it, and nothing stayed behind. */
function isSettled(progress: BotMoveProgress): boolean {
  if (!('result' in progress)) {
    return false
  }
  if (progress.result === 'stayed') {
    return progress.reason === 'cancelled'
  }
  const { leftOut, left } = progress
  return left !== null && !leftOut.length && !left?.files.length && !left?.records.length
}

export function showBotMove(run: BotMoveRun): void {
  if (isSettled(run.progress)) {
    runs.delete(run.botId)
  } else {
    runs.set(run.botId, run)
  }
  publish()
}

/** Puts away what this run ended with. */
export function hideBotMove(run: string): void {
  for (const [botId, each] of runs) {
    if (each.run === run) {
      runs.delete(botId)
      publish()
    }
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
