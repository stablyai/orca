import {
  readBackgroundStartHold,
  type BackgroundStartHold,
  type BackgroundStartHoldDeps
} from '../../../agent-session/records/agent-session-background-start-hold'
import {
  deferUntilWslDistroRunning,
  readConfirmedRunningWslDistros
} from '../../../../wsl/discovery/wsl-background-distro-gate'

/** A distro started outside Orca, or a failed check, reports nothing: look again while mail waits. */
const RECHECK_MS = 30_000

type MailHold = BackgroundStartHold & {
  /** What waits for the distro, by name: a mailbox, or the chat's own queue. */
  waiting: Map<string, () => void>
  cancel: () => void
}

// Only a wait: the mail stays unread in its mailbox, or a card in the chat, across a restart.
const holds = new Map<string, MailHold>()
let recheck: ReturnType<typeof setTimeout> | null = null

/** The last answer for a chat whose agent mail waits for its distro. */
export function heldMailDistro(sessionId: string): BackgroundStartHold | undefined {
  return holds.get(sessionId)
}

/** The chat's mail changed owner: each waiter looks again, and those still owed wait again. */
export function recheckMailDistroHold(sessionId: string): void {
  // After the caller, which may still be taking the chat's identity away.
  setTimeout(() => release(sessionId), 0).unref()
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
    cancel: answer.distro
      ? deferUntilWslDistroRunning(answer.distro, `agent-mail:${sessionId}`, () =>
          release(sessionId)
        )
      : () => {}
  })
  armRecheck()
  return true
}

function armRecheck(): void {
  if (holds.size > 0) {
    recheck ??= setTimeout(() => void recheckHolds(), RECHECK_MS).unref()
  } else if (recheck) {
    clearTimeout(recheck)
    recheck = null
  }
}

/** One list for every waiting chat: a confirmed one releases those whose distro runs. It boots none. */
async function recheckHolds(): Promise<void> {
  recheck = null
  await readConfirmedRunningWslDistros({
    startedAfter: performance.now(),
    bypassFailureBackoff: true
  })
  for (const [sessionId, { distro }] of holds) {
    if (distro === null) {
      release(sessionId)
    }
  }
  armRecheck()
}

/** Each one asks again before it sends, so a distro that stopped meanwhile holds it again. */
function release(sessionId: string): void {
  const hold = holds.get(sessionId)
  hold?.cancel()
  holds.delete(sessionId)
  armRecheck()
  for (const run of hold?.waiting.values() ?? []) {
    try {
      run()
    } catch (error) {
      console.warn('[orchestration] looking at held mail again failed', { sessionId, error })
    }
  }
}
