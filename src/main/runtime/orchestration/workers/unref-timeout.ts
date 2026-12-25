import { unrefTimer } from '#shared/timers/unref-timer'

/** A timeout that never keeps the process running. */
export function startUnrefTimeout(run: () => void, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  unrefTimer(timer)
  return { cancel: () => clearTimeout(timer) }
}
