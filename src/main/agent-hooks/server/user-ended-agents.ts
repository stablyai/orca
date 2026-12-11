/** Every agent exit ends its presence; only one a user chose ends its conversation and retires the
 *  pane's saved resume. A signal (a host power-off's SIGTERM, the OOM killer) or a process simply
 *  found gone keeps the resume, so the pane comes back with its conversation (#9827). */

import {
  isSameAgentProcess,
  type AgentProcessPresence
} from '../../../shared/agent-status/process/agent-process-presence'
import type { AgentExitEvidence } from './agent-exit-evidence'

/** A quit's hook, command mark and presence probe land within moments of each other, in any order. */
export const USER_END_PROOF_WINDOW_MS = 10_000

/** A user's end seen before its exit was recorded, waiting for that exit. */
export class UserEndedAgents {
  private readonly provenAt = new Map<string, { at: number; explicit: boolean }>()

  note(paneKeys: Iterable<string>, at: number, explicit = false): void {
    for (const key of paneKeys) {
      const existing = this.provenAt.get(key)
      const keepExplicit =
        explicit || (existing?.explicit === true && at - existing.at <= USER_END_PROOF_WINDOW_MS)
      this.provenAt.set(key, { at, explicit: keepExplicit })
    }
  }

  /** Spends a fresh proof under any of the pane's keys. */
  take(paneKeys: Iterable<string>, at: number): 'explicit' | 'mark' | null {
    let result: 'explicit' | 'mark' | null = null
    for (const key of paneKeys) {
      const noted = this.provenAt.get(key)
      this.provenAt.delete(key)
      if (noted !== undefined && at - noted.at <= USER_END_PROOF_WINDOW_MS) {
        result = noted.explicit ? 'explicit' : (result ?? 'mark')
      }
    }
    return result
  }
}

/** One exit recorded again (a mark's probe and its recheck both find the process gone): an end
 *  already recorded as the user's stays the user's, as the proof it spent is gone. */
export function repeatsUserEndedExit(
  prior: AgentExitEvidence | undefined,
  ended: AgentProcessPresence,
  at: number
): boolean {
  if (!prior || prior.resumeKept) {
    return false
  }
  return prior.process && ended.process
    ? isSameAgentProcess(prior.process, ended.process)
    : !prior.process && !ended.process && at - prior.at <= USER_END_PROOF_WINDOW_MS
}
