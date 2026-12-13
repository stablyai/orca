import { browserCopySelection } from './mobile-browser-command-operations'

export type CopySelectionOutcome =
  | { kind: 'copy'; text: string }
  | { kind: 'empty' }
  | { kind: 'tooLarge' }

type CopySelectionReply = ReturnType<typeof browserCopySelection.interpret>

/** What a host's selection read means for the phone: text to copy, or why there is none. */
export function copySelectionOutcome(reply: CopySelectionReply): CopySelectionOutcome {
  if (reply.tooLarge) {
    return { kind: 'tooLarge' }
  }
  return reply.text ? { kind: 'copy', text: reply.text } : { kind: 'empty' }
}
