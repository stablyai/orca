import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import type { AgyTerminalNote } from './antigravity-running-pane-move-types'

/** The note a listed agy terminal keeps, or a new one on `unnoted` once agy was started again. */
export function continueAgyTerminalNote(
  noted: AgyTerminalNote | undefined,
  conversationId: string | null,
  unnoted: string
): AgyTerminalNote {
  if (
    noted &&
    (!noted.conversationId || !conversationId || noted.conversationId === conversationId)
  ) {
    return { ...noted, conversationId: conversationId ?? noted.conversationId }
  }
  noted?.exit()
  return {
    account: unnoted,
    conversationId,
    exit: AGY_HOST_SELECTION.track(unnoted),
    inferred: true
  }
}
