import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** Disclose input lost during endpoint replacement; say may because unacknowledged writes can reach the old shell and retyping could duplicate them. */
export function notifyTerminalInputNotSent(tabId: string): void {
  toast.info(
    translate(
      'terminal.restartedInputNotSent',
      'The terminal restarted while you were typing, so some input may not have reached it. Check the new shell before typing it again.'
    ),
    // Why an id: every pane of a tab can report the same loss.
    { id: `terminal-input-not-sent:${tabId}` }
  )
}

/** Keys typed while a terminal was still starting were dropped so they could not reach the wrong shell. */
export function notifyTerminalTypingDiscardedBeforeBind(tabId: string): void {
  toast.info(
    translate(
      'terminal.typingBeforeStartNotSent',
      'Some keys typed while the terminal was starting were not sent.'
    ),
    { id: `terminal-typing-discarded-before-bind:${tabId}` }
  )
}

/** A paste was held for a starting shell that never said it was ready. */
export function notifyEarlyPasteNotSent(tabId: string): void {
  toast.info(
    translate(
      'terminal.earlyPasteNotSent',
      'The paste was not sent because the shell is not ready yet. Anything typed after it was cleared too. Paste again to send it as is.'
    ),
    { id: `terminal-early-paste-not-sent:${tabId}` }
  )
}
