import {
  readBackgroundStartHold,
  type BackgroundStartHold,
  type BackgroundStartHoldDeps
} from '../../../agent-session/records/agent-session-background-start-hold'
import { deferUntilWslDistroRunning } from '../../../../wsl/discovery/wsl-background-distro-gate'

const FAILED_CHECK_RETRY_MS = 60_000

type MailHold = BackgroundStartHold & {
  /** What waits for the distro, by name: a mailbox, or the chat's own queue. */
  waiting: Map<string, () => void>
  cancel: () => void
}

// Only a wait: the mail stays unread in its mailbox, or a card in the chat, across a restart.
const holds = new Map<string, MailHold>()

/** The last answer for a chat whose agent mail waits for its distro. */
export function heldMailDistro(sessionId: string): BackgroundStartHold | undefined {
  return holds.get(sessionId)
}

export function forgetMailDistroHold(sessionId: string): void {
  holds.get(sessionId)?.cancel()
  holds.delete(sessionId)
}

/** Agent mail is no user action: true when it must wait, and then `run` is called once it may go. */
export async function holdMailForStoppedDistro(
  deps: BackgroundStartHoldDeps,
  sessionId: string,
  waiter: { name: string; run: () => void }
): Promise<boolean> {
  const answer = await readBackgroundStartHold(deps, sessionId, 'agent-mail')
  const previous = holds.get(sessionId)
  if (!answer) {
    previous?.waiting.delete(waiter.name)
    release(sessionId)
    return false
  }
  previous?.cancel()
  const waiting = (previous?.waiting ?? new Map<string, () => void>()).set(waiter.name, waiter.run)
  holds.set(sessionId, {
    ...answer,
    waiting,
    cancel: whenItMayRun(answer.distro, sessionId, () => release(sessionId))
  })
  return true
}

function whenItMayRun(distro: string | null, sessionId: string, run: () => void): () => void {
  if (distro) {
    return deferUntilWslDistroRunning(distro, `agent-mail:${sessionId}`, run)
  }
  const timer = setTimeout(run, FAILED_CHECK_RETRY_MS).unref()
  return () => clearTimeout(timer)
}

/** Each one asks again before it sends, so a distro that stopped meanwhile holds it again. */
function release(sessionId: string): void {
  const waiting = holds.get(sessionId)?.waiting
  forgetMailDistroHold(sessionId)
  waiting?.forEach((run) => run())
}
