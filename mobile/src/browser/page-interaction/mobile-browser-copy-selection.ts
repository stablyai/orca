import { browserCopySelection } from './mobile-browser-command-operations'

export type CopySelectionOutcome =
  | { kind: 'copy'; text: string }
  | { kind: 'empty' }
  | { kind: 'unreadable' }
  | { kind: 'tooLarge' }

type CopySelectionReply = ReturnType<typeof browserCopySelection.interpret>

/** What a host's selection read means for the phone: text to copy, or why there is none. */
export function copySelectionOutcome(reply: CopySelectionReply): CopySelectionOutcome {
  if (reply.tooLarge) {
    return { kind: 'tooLarge' }
  }
  // The host sets forwardKeypress when it could not read the selection (e.g. a cross-origin iframe).
  if (reply.forwardKeypress) {
    return { kind: 'unreadable' }
  }
  return reply.text ? { kind: 'copy', text: reply.text } : { kind: 'empty' }
}
