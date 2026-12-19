import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botHomeWorktreeId } from '../bots/host-bots-read'
import { hostParamMatches } from '../navigation/host-stack-route-match'
import type { workspaceOnScreen } from '../notifications/delivery-policy/notification-viewing-policy'
import type { ShortcutSendOutcome } from './attempt-shortcut-send'
import type { ShortcutSend } from './pending-shortcut-sends'

type ShortcutHomeApp = {
  /** `current` false by the time the computer answers drops the open; `opened` says if it has a chat. */
  open: (send: ShortcutSend, current: () => boolean, opened: (chat: boolean) => void) => void
  onScreen: () => ReturnType<typeof workspaceOnScreen>
}

// Each leaves the user with the bot's chat to read: the message, or why it isn't there.
const LOOK_IN_CHAT: ReadonlySet<ShortcutSendOutcome['kind']> = new Set([
  'delivered',
  'rejected',
  'maybe-sent'
])

/**
 * Opens each send's Home once a launch, so a retry never takes the user off another screen, and once
 * more when the send is done with if that Home had no chat and is still on screen.
 */
export function createShortcutHomeOpens(app: ShortcutHomeApp) {
  const opens = new Map<string, 'opening' | 'finished' | 'no-chat' | 'done'>()
  let newest: ShortcutSend | null = null

  const isNewest = (send: ShortcutSend) => newest?.id === send.id
  const stillOnHome = (send: ShortcutSend) => {
    const shown = app.onScreen()
    return (
      isNewest(send) &&
      shown !== null &&
      hostParamMatches(shown.hostId, send.bot.pairedHostId) &&
      hostParamMatches(shown.worktreeId, botHomeWorktreeId(send.bot)) &&
      (shown.executionHost ?? LOCAL_EXECUTION_HOST_ID) === send.bot.executionHostId
    )
  }
  // Asked again as the computer answers: the user may have left while it did.
  const showAgain = (send: ShortcutSend) =>
    app.open(
      send,
      () => stillOnHome(send),
      () => {}
    )

  return {
    open(send: ShortcutSend): void {
      if (opens.has(send.id)) {
        return
      }
      opens.set(send.id, 'opening')
      // With sends to two bots, the later one's Home stays on screen.
      if (newest && newest.createdAt > send.createdAt) {
        return
      }
      newest = send
      app.open(
        send,
        () => isNewest(send),
        (chat) => {
          const finished = opens.get(send.id) === 'finished'
          opens.set(send.id, chat || finished ? 'done' : 'no-chat')
          if (!chat && finished) {
            showAgain(send)
          }
        }
      )
    },
    finished(send: ShortcutSend, outcome: ShortcutSendOutcome['kind']): void {
      if (!LOOK_IN_CHAT.has(outcome)) {
        return
      }
      const before = opens.get(send.id)
      opens.set(send.id, before === 'opening' ? 'finished' : 'done')
      if (before === 'no-chat' && stillOnHome(send)) {
        showAgain(send)
      }
    }
  }
}
