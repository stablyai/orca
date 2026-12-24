import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { botHomeWorktreeId } from '../bots/core/host-bots-read'
import { hostParamMatches } from '../navigation/host-stack-route-match'
import { readWorkspaceRouteExecutionHost } from '../navigation/route-param-reader'
import { workspaceOnScreen } from '../notifications/delivery-policy/notification-viewing-policy'
import type { ShortcutSendOutcome } from './attempt-shortcut-send'
import type { ShortcutSend } from './pending-shortcut-sends'

type ShortcutHomeApp = {
  /** `current` false by the time the computer answers drops the open; `opened` says if it has a chat. */
  open: (send: ShortcutSend, current: () => boolean, opened: (chat: boolean) => void) => void
  onScreen: () => ReturnType<typeof workspaceOnScreen>
}

export type ShortcutRouteParams = {
  hostId?: string
  worktreeId?: string
  executionHost?: string
  open?: string
  expectedPeerFingerprint?: string | string[]
}

/** The workspace the route shows; one reached through a relay alias may be another computer's. */
export function shortcutScreenOf(
  pathname: string,
  params: ShortcutRouteParams
): ReturnType<typeof workspaceOnScreen> {
  const executionHost = readWorkspaceRouteExecutionHost(params.executionHost)
  return workspaceOnScreen(pathname, { ...params, executionHost })
}

// Each leaves the user with the bot's chat to read: the message, or why it isn't there.
const LOOK_IN_CHAT: ReadonlySet<ShortcutSendOutcome['kind']> = new Set([
  'delivered',
  'rejected',
  'maybe-sent'
])

/**
 * Opens each send's Home once a launch, so a retry never takes the user off another screen, and once
 * more when a send to that bot is done with if that Home had no chat and the user hasn't left it.
 */
export function createShortcutHomeOpens(app: ShortcutHomeApp) {
  const asked = new Set<string>()
  // Once per send each launch, so a retry doesn't repeat the alert.
  const told = new Set<string>()
  const toldKey = (send: ShortcutSend) => `${send.id} ${send.triedSessionId ? 'tried' : ''}`
  // With sends to two bots, the later one's Home stays on screen.
  let home: { send: ShortcutSend; noChat: boolean; shown: boolean; finished: boolean } | null = null

  const onHome = (send: ShortcutSend) => {
    const shown = app.onScreen()
    return (
      shown !== null &&
      // A shared session is never a bot's Home.
      'worktreeId' in shown &&
      hostParamMatches(shown.hostId, send.bot.pairedHostId) &&
      hostParamMatches(shown.worktreeId, botHomeWorktreeId(send.bot)) &&
      (shown.executionHost ?? LOCAL_EXECUTION_HOST_ID) === send.bot.executionHostId
    )
  }

  const openAgainIfDue = () => {
    if (!home?.noChat) {
      return
    }
    const { send, shown } = home
    const here = onHome(send)
    home.shown ||= here
    // Not shown yet: the app is still bringing it up.
    if (!home.finished || (!here && !shown)) {
      return
    }
    home.noChat = false
    if (here) {
      app.open(
        send,
        // Asked again as the computer answers: the user may have left while it did.
        () => home?.send.id === send.id && onHome(send),
        () => {}
      )
    }
  }

  const open = (send: ShortcutSend): void => {
    if (asked.has(send.id)) {
      return
    }
    asked.add(send.id)
    if (home && home.send.createdAt > send.createdAt) {
      return
    }
    const opening = { send, noChat: false, shown: false, finished: false }
    home = opening
    app.open(
      send,
      () => home === opening,
      (chat) => {
        opening.noChat = !chat
        openAgainIfDue()
      }
    )
  }

  return {
    open,
    /** One bot's sends are waiting: opens its Home and gives the one to tell the user about, if any. */
    waiting(sends: readonly ShortcutSend[]): ShortcutSend | null {
      const untold = sends.filter((send) => !told.has(toldKey(send)))
      const latest = untold.find((send) => send.triedSessionId) ?? untold.at(-1)
      if (!latest) {
        return null
      }
      open(latest)
      for (const send of sends) {
        told.add(toldKey(send))
        // They share a Home, so a later try mustn't bring the user back to it.
        asked.add(send.id)
      }
      return latest
    },
    finished(send: ShortcutSend, outcome: ShortcutSendOutcome['kind']): void {
      // Any message to that bot will do: the one Home opened for may have been taken back.
      if (home?.send.bot.id === send.bot.id && LOOK_IN_CHAT.has(outcome)) {
        home.finished = true
        openAgainIfDue()
      }
    },
    screenChanged: openAgainIfDue
  }
}
