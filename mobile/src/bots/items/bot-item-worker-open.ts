// Where an item's linked worker is, by its Dispatch: the host finds it (reopening a terminal Orca closed),
// so a worker opens even when the Chats tree hasn't loaded its page.
import { structuredSessionOpenFailure } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import type { MobileGroupRoomTarget } from '../../session/native-chat/agent-session/mobile-group-member-room'
import { mobileStructuredSessionOpenMessage } from '../../session/native-chat/agent-session/mobile-structured-session-open-message'
import {
  openMobileStructuredSessionWithRedirect,
  type MobilePairedRedirectContext,
  type MobileResolvedSessionHost,
  type MobileSessionLocateOutcome
} from '../../session/native-chat/agent-session/mobile-paired-server-redirect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

async function locateBotItemWorker(
  client: RpcClient,
  dispatchId: string,
  current: () => boolean,
  hostContext?: MobilePairedRedirectContext
): Promise<MobileSessionLocateOutcome> {
  const deadline = Date.now() + 15_000
  try {
    return await openMobileStructuredSessionWithRedirect({
      client,
      current,
      deadline,
      hostContext,
      source: {
        kind: 'sender',
        party: { address: `dispatch:${dispatchId}`, terminalHandle: null, orcaSessionId: null },
        messageIds: []
      }
    })
  } catch (error) {
    return { failure: structuredSessionOpenFailure(error) }
  }
}

/** Opens a worker at its known pane; a chat worker, a remote worker, or one with no place loaded,
 *  where the host finds its Dispatch (its chat, a group member's room, a `/clear` successor's,
 *  a reopened terminal, or a paired-server redirect). */
export function openBotItemWorker(
  worker: BotChatTreeWorker,
  deps: {
    client: RpcClient | null
    loaded: readonly BotChatTreeWorker[]
    open: (worker: BotChatTreeWorker, resolvedHost?: MobileResolvedSessionHost) => void
    /** On the server `client` reads, or `resolvedHost` after a paired-server redirect. */
    room: (room: MobileGroupRoomTarget, resolvedHost?: MobileResolvedSessionHost) => void
    current: () => boolean
    showToast: (message: string) => void
    hostContext?: MobilePairedRedirectContext
  }
): void {
  const known =
    (worker.dispatchId && deps.loaded.find((entry) => entry.dispatchId === worker.dispatchId)) ||
    worker
  const { dispatchId } = known
  if (
    known.host !== 'remote' &&
    known.worktreeId &&
    (known.paneKey || !dispatchId || !deps.client)
  ) {
    deps.open(known)
    return
  }
  if (!deps.client || !dispatchId) {
    return
  }
  void locateBotItemWorker(deps.client, dispatchId, deps.current, deps.hostContext).then(
    (found) => {
      if (!deps.current() || 'superseded' in found) {
        return
      }
      if ('worktreeId' in found) {
        const { resolvedHost, worktreeId, paneKey } = found
        deps.open({ ...known, worktreeId, paneKey }, resolvedHost)
        return
      }
      if ('room' in found) {
        deps.room(found.room, found.resolvedHost)
      } else {
        const { reason, surface, workspaceKind } = found.failure
        deps.showToast(
          mobileStructuredSessionOpenMessage(reason, known.title, surface, workspaceKind)
        )
      }
    }
  )
}
