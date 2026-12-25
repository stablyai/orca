import type { ClaudeSession } from '../claude-structured-session-state'
import { claudeHeldSends } from '../turns/claude-command-lifecycle'

/** Reports each change of the sends this child holds once, after the frame that made it: the host
 *  counts them as running work, and nothing else tells it they moved. */
export function reportClaudeHeldSends(session: ClaudeSession, report: () => void): void {
  let reported = claudeHeldSends(session)
  let queued = false
  session.noteHeldSendsMoved = () => {
    if (queued) {
      return
    }
    queued = true
    queueMicrotask(() => {
      queued = false
      const held = claudeHeldSends(session)
      if (held.size === reported.size && [...held].every((id) => reported.has(id))) {
        return
      }
      reported = held
      report()
    })
  }
}
