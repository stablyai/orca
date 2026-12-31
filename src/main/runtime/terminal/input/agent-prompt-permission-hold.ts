import type { AgentPromptActivity } from './agent-prompt-submission-verification'

/** Opt-in permission holds re-read the writer's predicate until clear, exit or abort; the writer owns binding validity. */

/** A title- or screen-only answer moves no hook row, so the predicate is also re-read on a timer. */
export const AGENT_PROMPT_PERMISSION_RECHECK_MS = 1_000

/** The writer's pre-paste refusal under `wait`: no byte was written, so the hold may resume. */
export class AgentPromptPermissionReturnedError extends Error {
  constructor() {
    super('agent_prompt_blocked')
    this.name = 'AgentPromptPermissionReturnedError'
  }
}

export class AgentPromptBlockedError extends Error {
  constructor(readonly source: AgentPromptActivity['permissionSource']) {
    super('agent_prompt_blocked')
  }
}

export type AgentPromptPermissionHold = {
  /** The writer's predicate; throws when the write must not happen at all (binding changed). */
  isBlocked: () => boolean
  /** Brings screen evidence current before a timed re-read; undefined when nothing needs reading. */
  refresh?: () => Promise<void> | undefined
  /** Hook-store changes for the pane; absent when the pane has no key. */
  subscribeStatus?: (wake: () => void) => () => void
  subscribeExit: (exited: () => void) => () => void
  signal?: AbortSignal
}

export function isAgentPromptPermissionBlocked(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): boolean {
  return current.status === 'permission' || current.permissionSequence > baseline.permissionSequence
}

export function assertAgentPromptPermissionSafe(
  baseline: AgentPromptActivity,
  current: AgentPromptActivity
): void {
  if (isAgentPromptPermissionBlocked(baseline, current)) {
    throw new AgentPromptBlockedError(current.permissionSource)
  }
}

/** No timeout: lost SSH contact does not prove exit or end the hold. */
export function waitWhileAgentPromptBlocked(hold: AgentPromptPermissionHold): Promise<void> {
  return new Promise((resolve, reject) => {
    const releases: (() => void)[] = []
    let done = false
    const finish = (error?: Error): void => {
      if (done) {
        return
      }
      done = true
      releases.forEach((release) => release())
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const own = (release: () => void): void => {
      if (done) {
        release()
      } else {
        releases.push(release)
      }
    }
    const check = (): void => {
      if (done) {
        return
      }
      if (hold.signal?.aborted) {
        finish(new Error('request_aborted'))
        return
      }
      try {
        if (!hold.isBlocked()) {
          finish()
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error('terminal_handle_stale'))
      }
    }
    // Subscribed before the first read, so an answer landing between them is not missed.
    if (hold.subscribeStatus) {
      own(hold.subscribeStatus(check))
    }
    own(hold.subscribeExit(() => finish(new Error('terminal_not_writable'))))
    if (hold.signal) {
      const signal = hold.signal
      const onAbort = (): void => finish(new Error('request_aborted'))
      signal.addEventListener('abort', onAbort)
      own(() => signal.removeEventListener('abort', onAbort))
    }
    const recheck = (): void => {
      const refreshed = hold.refresh?.()
      if (refreshed) {
        void refreshed.then(check, check)
      } else {
        check()
      }
    }
    recheck()
    if (!done) {
      const timer = setInterval(recheck, AGENT_PROMPT_PERMISSION_RECHECK_MS)
      own(() => clearInterval(timer))
    }
  })
}
