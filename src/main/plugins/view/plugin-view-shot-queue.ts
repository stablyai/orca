import type { WebContents } from 'electron'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../../shared/concurrency/deadline-settle-notifier'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'

const lastShot = new WeakMap<WebContents, Promise<unknown>>()

/** Runs `shot` once every earlier shot on `contents` has ended, failed ones included.
 *  Why: the renderer keeps one capture state, and a later shot's begin moves an earlier one's panel.
 *  A shot its caller gave up on while it waited sends the renderer nothing; one that started runs
 *  on to its end-capture. */
export function queuePluginShot<T>(
  contents: WebContents,
  signal: AbortSignal | undefined,
  shot: () => Promise<T>
): Promise<T> {
  const next = (lastShot.get(contents) ?? Promise.resolve()).then(() => {
    throwIfSignalAborted(signal)
    return shot()
  })
  lastShot.set(
    contents,
    next.catch(() => undefined)
  )
  return next
}

const PLUGIN_SHOT_STEP_TIMEOUT_REASON = 'shot_step_timeout'
// Why 10s: each step is one capture, script, file call or plugin list, which takes well under
// a second; the renderer waits a shot may need (draw, settle, acts, end-capture) keep their own
// limits.
const PLUGIN_SHOT_STEP_TIMEOUT_MS = 10_000

/** Fails a shot when a main-side step it awaits never ends, so its cleanup still runs and the
 *  window's later shots start. Why per step and not per shot: a shot cut off from outside would
 *  skip its own end-capture, and could wake later and move the next shot's renderer state. */
export async function withinPluginShotStep<T>(step: Promise<T>, what: string): Promise<T> {
  const settled = await beforeDeadline(step, monotonicNow() + PLUGIN_SHOT_STEP_TIMEOUT_MS)
  if (settled === DEADLINE_PASSED) {
    throw new PluginCliError(
      'invalid_argument',
      `Orca did not finish ${what} within ${PLUGIN_SHOT_STEP_TIMEOUT_MS / 1000}s.`,
      {
        reason: PLUGIN_SHOT_STEP_TIMEOUT_REASON,
        nextSteps: ['Run this again; if it stops at the same step, restart Orca.']
      }
    )
  }
  return settled
}
