import type { ShortcutSend } from './pending-shortcut-sends'

type ShortcutHomeApp = {
  /** `current` false by the time the computer answers drops the open; `opened` says if it has a chat. */
  open: (send: ShortcutSend, current: () => boolean, opened: (chat: boolean) => void) => void
  /** Whether the bot's computer is still the one on screen. */
  onScreen: (send: ShortcutSend) => boolean
}

/**
 * Opens each send's Home once a launch, so a retry never takes the user off another screen, and once
 * more when the message is delivered if that Home had no chat to show it in.
 */
export function createShortcutHomeOpens(app: ShortcutHomeApp) {
  const opens = new Map<string, 'opening' | 'delivered' | 'no-chat' | 'done'>()
  let newest: ShortcutSend | null = null

  const show = (send: ShortcutSend) =>
    app.open(
      send,
      () => newest?.id === send.id,
      (chat) => {
        const before = opens.get(send.id)
        opens.set(send.id, chat || before !== 'opening' ? 'done' : 'no-chat')
        if (!chat && before === 'delivered') {
          show(send)
        }
      }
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
      show(send)
    },
    delivered(send: ShortcutSend): void {
      const before = opens.get(send.id)
      opens.set(send.id, before === 'opening' ? 'delivered' : 'done')
      if (before === 'no-chat' && newest?.id === send.id && app.onScreen(send)) {
        show(send)
      }
    }
  }
}
