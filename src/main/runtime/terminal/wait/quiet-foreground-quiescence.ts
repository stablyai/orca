import type { QuietForegroundLane } from './tui-idle-evidence'

type QuiescencePaintDeps = {
  quiescenceMs: number
  hasCommandPainted(ptyId: string): boolean
  awaitsLaunchPaint(ptyId: string): boolean
}

/** Open lanes accept missing clocks as uncorroborated quiet for unseen daemon output; caller timeouts remain and delivery cannot use this lane.
 * A fresh explicit-command launch on the open lane, and known agents on after-paint lanes, must first paint their own command output, excluding shell prompts/echo. */
export function isQuietForQuiescence(
  lastOutputAt: number | null,
  lane: QuietForegroundLane,
  ptyId: string,
  deps: QuiescencePaintDeps
): boolean {
  if (lane === 'after-paint' && !deps.hasCommandPainted(ptyId)) {
    return false
  }
  if (lane === 'open' && deps.awaitsLaunchPaint(ptyId)) {
    return false
  }
  if (lastOutputAt === null) {
    return lane === 'open'
  }
  return Date.now() - lastOutputAt >= deps.quiescenceMs
}
