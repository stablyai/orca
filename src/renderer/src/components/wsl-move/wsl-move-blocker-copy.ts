/** What holds a move back, and what the user can do about it. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  WslMoveBlocker,
  WslMoveBlockerKind,
  WslMoveBlockingChat
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMovePanesToClose } from './wsl-move-blocking-pane'

export function wslMoveBlockerTitle(
  { kind, ids: { length: n }, chats }: WslMoveBlocker,
  t: Translate = translate
): string {
  const one = n === 1
  if (chats) {
    return wslMoveChatBlockerTitle(kind, chats, t)
  }
  switch (kind) {
    case 'agent-working':
      return one
        ? t('wslMove.blocker.agentWorkingOne', 'An agent is working or waiting for an answer')
        : t(
            'wslMove.blocker.agentWorkingMany',
            '{{n}} agents are working or waiting for an answer',
            { n }
          )
    case 'process-running':
      return one
        ? t('wslMove.blocker.processRunningOne', 'A terminal is running a program')
        : t('wslMove.blocker.processRunningMany', '{{n}} terminals are running a program', {
            n
          })
    case 'agent-not-resumable':
      return one
        ? t('wslMove.blocker.agentNotResumableOne', 'An agent cannot be resumed after the move')
        : t(
            'wslMove.blocker.agentNotResumableMany',
            '{{n}} agents cannot be resumed after the move',
            { n }
          )
    case 'unverifiable':
      return one
        ? t('wslMove.blocker.unverifiableOne', 'Orca cannot check a terminal right now')
        : t('wslMove.blocker.unverifiableMany', 'Orca cannot check {{n}} terminals right now', {
            n
          })
    case 'automation-running':
      return one
        ? t('wslMove.blocker.automationRunningOne', 'An automation run is active')
        : t('wslMove.blocker.automationRunningMany', '{{n}} automation runs are active', {
            n
          })
    case 'dispatch-running':
      return one
        ? t('wslMove.blocker.dispatchRunningOne', 'An agent task is in progress')
        : t('wslMove.blocker.dispatchRunningMany', '{{n}} agent tasks are in progress', {
            n
          })
    case 'scrollback-too-large':
      return one
        ? t(
            'wslMove.blocker.scrollbackTooLargeOne',
            'A terminal has too much output history to move'
          )
        : t(
            'wslMove.blocker.scrollbackTooLargeMany',
            '{{n}} terminals have too much output history to move',
            { n }
          )
  }
}

function wslMoveChatBlockerTitle(
  kind: WslMoveBlockerKind,
  chats: readonly WslMoveBlockingChat[],
  t: Translate
): string {
  const named = chats.flatMap(({ title }) => title ?? [])
  const names = named.length === chats.length ? named.join(', ') : null
  if (kind === 'unverifiable') {
    return names
      ? t(
          'wslMove.blocker.chatUnverifiableNamed',
          'Orca cannot check these chats right now: {{names}}',
          { names }
        )
      : t('wslMove.blocker.chatUnverifiable', 'Orca cannot check a chat right now')
  }
  return names
    ? t('wslMove.blocker.chatWorkingNamed', 'Chats working or waiting for an answer: {{names}}', {
        names
      })
    : t('wslMove.blocker.chatWorking', 'A chat is working or waiting for an answer')
}

/** Waiting helps only while no terminal is one that Orca can never check. */
function unverifiableHint(blocker: WslMoveBlocker, t: Translate): string {
  const toClose = wslMovePanesToClose(blocker).length
  // Resource Manager also lists other projects' terminals, so the text names whose to end.
  const hasNoTab = Object.values(blocker.causes ?? {}).includes('no_pane')
  const hints = [
    ...(toClose === 1
      ? [t('wslMove.blockerHint.closeTerminal', 'Close this terminal, then check again.')]
      : toClose > 1
        ? [t('wslMove.blockerHint.closeTerminals', 'Close these terminals, then check again.')]
        : []),
    ...(hasNoTab
      ? [
          t(
            'wslMove.blockerHint.endTerminalsNoTab',
            'Open Resource Manager in the status bar and end the terminals of these projects that have no tab, then check again.'
          )
        ]
      : [])
  ]
  return hints.length > 0
    ? hints.join(' ')
    : t(
        'wslMove.blockerHint.unverifiable',
        'Wait a moment, then check again. Nothing is stopped to make the move happen.'
      )
}

/** What the user can do about a blocker kind, given the actions main offers for it. */
export function wslMoveBlockerHint(blocker: WslMoveBlocker, t: Translate = translate): string {
  const { kind, ids, chats, causes } = blocker
  if (chats && kind === 'agent-working') {
    return t(
      'wslMove.blockerHint.chatWorking',
      'Let it finish, or stop it in the chat, then check again.'
    )
  }
  switch (kind) {
    case 'agent-working':
      return t(
        'wslMove.blockerHint.agentWorking',
        'Let it finish, or stop it in its terminal, then check again.'
      )
    case 'process-running':
      if (ids.every((id) => causes?.[id] === 'opencode_service')) {
        return t(
          'wslMove.blockerHint.openCodeService',
          "OpenCode is still running in the background. Run `opencode service stop` in this terminal to stop it. This also stops OpenCode's work in other terminals."
        )
      }
      return t(
        'wslMove.blockerHint.processRunning',
        'Stop the program (for example a dev server or editor), then check again.'
      )
    case 'agent-not-resumable':
      return t(
        'wslMove.blockerHint.agentNotResumable',
        'Exit the agent in its terminal, then check again.'
      )
    case 'unverifiable':
      return unverifiableHint(blocker, t)
    case 'automation-running':
    case 'dispatch-running':
      return t('wslMove.blockerHint.wait', 'Wait for it to finish, then check again.')
    case 'scrollback-too-large':
      return t(
        'wslMove.blockerHint.scrollbackTooLarge',
        'Clear the terminal output in those terminals, then check again.'
      )
  }
}
