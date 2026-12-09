import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotGroupRoomRow } from '../../../../shared/bots/bot-group-room-order'

export const BOT_GROUP_WINDOW_MIN_LOADED_POSTS = 256

export function isBotGroupWindowHarnessScope(input: {
  optedIn: boolean
  webClient: boolean
  hostId?: string
  threaded: boolean
  hasRemoteMembers: boolean
}): boolean {
  return (
    input.optedIn &&
    !input.webClient &&
    input.hostId === LOCAL_EXECUTION_HOST_ID &&
    !input.threaded &&
    !input.hasRemoteMembers
  )
}

export function blocksBotGroupWindow(
  session:
    | {
        status: string
        readable: boolean
        isWorking: boolean
        sendOut: boolean
        stopPressed: boolean
        prompts: readonly unknown[]
      }
    | undefined
): boolean {
  return (
    !session ||
    session.status !== 'ready' ||
    !session.readable ||
    session.isWorking ||
    session.sendOut ||
    session.stopPressed ||
    session.prompts.length !== 0
  )
}

export type BotGroupTimelineViewState = {
  loadedPosts: number
  visible: boolean
  focusedGroup: boolean
  unread: boolean
  working: boolean
  finding: boolean
  blockedSession: boolean
}

export function canWindowBotGroupTimeline(
  view: BotGroupTimelineViewState,
  posts: readonly BotGroupRoomRow[]
): boolean {
  return (
    view.loadedPosts >= BOT_GROUP_WINDOW_MIN_LOADED_POSTS &&
    view.visible &&
    view.focusedGroup &&
    !view.unread &&
    !view.working &&
    !view.finding &&
    !view.blockedSession &&
    posts.every(
      (post) =>
        !post.remoteAsks?.length &&
        post.turns.every(
          // A legacy turn without any end evidence may still use a live session reader.
          (turn) =>
            turn.frozenItems !== undefined ||
            turn.reply !== undefined ||
            turn.revoked ||
            turn.error !== undefined
        )
    )
  )
}
