import type { Translate } from '@/i18n/use-translate'
import type {
  TerminalPromptQueueOpRefusal,
  TerminalPromptQueueSnapshot,
  TerminalPromptQueueUncertainCause
} from '../../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'

/** One line saying why the next prompt is not going out, or what the queue will do next. */
export function promptQueueStatusLine(
  t: Translate,
  snapshot: TerminalPromptQueueSnapshot | null,
  unsavedEditFolded: boolean
): string {
  if (unsavedEditFolded) {
    return t('terminal.promptQueue.status.unsavedEdit', 'You have an unsaved edit')
  }
  switch (snapshot?.paused) {
    case 'user':
      return t('terminal.promptQueue.status.paused', 'Paused. You can still add and edit.')
    case 'stopped':
      return t(
        'terminal.promptQueue.status.stopped',
        'The turn was stopped. Check the terminal, then resume.'
      )
    case 'uncertain':
      return t('terminal.promptQueue.status.uncertain', 'Check whether the first prompt was sent')
    case 'binding-lost':
      return t(
        'terminal.promptQueue.status.bindingLost',
        'The agent session ended. Its prompts can be copied or deleted.'
      )
    case 'command-needs-input':
      return t(
        'terminal.promptQueue.status.commandNeedsInput',
        'The command is waiting for you in the terminal. Resume when done.'
      )
    case 'disconnected':
      return t(
        'terminal.promptQueue.status.disconnected',
        'The terminal disconnected. Check it, then resume.'
      )
    case null:
    case undefined:
      break
  }
  switch (snapshot?.waiting) {
    case 'agent-busy':
      return t('terminal.promptQueue.status.agentBusy', 'Waiting for the current turn to finish')
    case 'approval':
      return t('terminal.promptQueue.status.approval', 'Waiting for you to respond in the terminal')
    case 'draft':
      return t('terminal.promptQueue.status.draft', 'The terminal has unsent text')
    case 'editing':
      return t('terminal.promptQueue.status.editing', 'Save or cancel the edit to continue')
    case 'not-ready':
      return t('terminal.promptQueue.status.notReady', 'Waiting for the agent to be ready')
    case 'agent-unrecognized':
      return t('terminal.promptQueue.status.agentUnrecognized', 'Waiting to recognize the agent')
    case null:
    case undefined:
      break
  }
  return snapshot?.items.some((item) => item.state === 'pending')
    ? t('terminal.promptQueue.status.queued', 'Queued')
    : t(
        'terminal.promptQueue.status.idle',
        'Prompts run one at a time, each after the last one finishes'
      )
}

export function promptQueueUncertainCause(
  t: Translate,
  cause: TerminalPromptQueueUncertainCause | undefined
): string {
  switch (cause) {
    case 'submit-withheld':
      return t(
        'terminal.promptQueue.uncertain.submitWithheld',
        'The text is in the agent’s input, but Enter was held back'
      )
    case 'still-in-composer':
      return t(
        'terminal.promptQueue.uncertain.stillInComposer',
        'The text stayed in the agent’s input after Enter'
      )
    case 'no-response':
      return t('terminal.promptQueue.uncertain.noResponse', 'Nothing changed on screen after Enter')
    case 'write-unknown':
    case 'disconnected':
    case undefined:
      return t(
        'terminal.promptQueue.uncertain.unknown',
        'The terminal may or may not have received it'
      )
  }
}

export function promptQueueRefusal(t: Translate, refused: TerminalPromptQueueOpRefusal): string {
  switch (refused) {
    case 'no-agent':
      return t(
        'terminal.promptQueue.refused.noAgent',
        'Start Claude Code or Codex in this pane to queue prompts'
      )
    case 'unsupported-agent':
      return t(
        'terminal.promptQueue.refused.unsupportedAgent',
        'The prompt queue works with Claude Code and Codex'
      )
    case 'no-terminal':
      return t('terminal.promptQueue.refused.noTerminal', 'This pane has no running terminal')
    case 'too-long':
      return t('terminal.promptQueue.refused.tooLong', 'This prompt is too long to queue')
    case 'full':
      return t('terminal.promptQueue.refused.full', 'The queue holds up to 50 prompts')
    case 'locked':
      return t(
        'terminal.promptQueue.refused.locked',
        'That prompt is already being sent or needs a check first'
      )
    case 'not-found':
      return t('terminal.promptQueue.refused.notFound', 'That prompt is no longer in the queue')
    case 'empty-text':
      return t('terminal.promptQueue.refused.emptyText', 'Type a prompt or command first')
  }
}
