// The moves that this desktop drives, as all of its windows show them. One that ended with something to say stays
// until a person has dealt with it.
import type { BotMoveProgress, BotMoveRun } from '#shared/rpc-contract/bot-move-start'

/** By run: what an earlier move of a bot left behind is still to be read while the next one runs. */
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

/** `tellsEnd`: also that it was called off. */
export function showBotMove(run: BotMoveRun, tellsEnd = false): void {
  const isMoved = (progress: BotMoveProgress) => 'result' in progress && progress.result === 'moved'
  for (const [id, { botId, progress }] of runs) {
    // Why an earlier try failed is over with the next one; what stayed behind, once the bot has moved again.
    if (id !== run.run && botId === run.botId && (isMoved(run.progress) || !isMoved(progress))) {
      runs.delete(id)
    }
  }
  const isCalledOff = 'reason' in run.progress && run.progress.reason === 'cancelled'
  if (isSettled(run.progress) && !(tellsEnd && isCalledOff)) {
    runs.delete(run.run)
  } else {
    runs.set(run.run, run)
  }
  publish()
}

/** Puts away what this run ended with. */
export function hideBotMove(run: string): void {
  if (runs.delete(run)) {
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
