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

export type CopySelectionNotice = 'copied' | 'tooLarge' | 'unreadable' | 'empty'

/** Acts on an outcome only while its pane is alive: a late reply must not overwrite a newer copy or announce one. */
export async function deliverCopySelectionOutcome(
  outcome: CopySelectionOutcome,
  deps: {
    isPaneLive: () => boolean
    writeText: (text: string) => Promise<void>
    notify: (notice: CopySelectionNotice) => void
  }
): Promise<void> {
  if (!deps.isPaneLive()) {
    return
  }
  if (outcome.kind !== 'copy') {
    deps.notify(outcome.kind)
    return
  }
  await deps.writeText(outcome.text)
  if (deps.isPaneLive()) {
    deps.notify('copied')
  }
}
