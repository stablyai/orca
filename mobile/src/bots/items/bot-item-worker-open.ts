// Where an item's linked worker is, by its Dispatch: the host finds it (reopening a terminal Orca closed),
// so a worker opens even when the Chats tree hasn't loaded its page.
import {
  structuredSessionOpenFailure,
  type StructuredSessionOpenFailure
} from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { mobileStructuredSessionOpenMessage } from '../../session/native-chat/agent-session/mobile-structured-session-open-message'
import {
  openMobileStructuredSessionWithRedirect,
  type MobilePairedRedirectContext,
  type MobileResolvedSessionHost
} from '../../session/native-chat/agent-session/mobile-paired-server-redirect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

async function locateBotItemWorker(
  client: RpcClient,
  dispatchId: string,
  current: () => boolean,
  hostContext?: MobilePairedRedirectContext
): Promise<
  | { worktreeId: string; paneKey: string; resolvedHost?: MobileResolvedSessionHost }
  | { failure: StructuredSessionOpenFailure }
  | { superseded: true }
> {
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
 *  where the host finds its Dispatch (its chat, a `/clear` successor's, a reopened terminal, or a
 *  paired-server redirect). */
export function openBotItemWorker(
  worker: BotChatTreeWorker,
  deps: {
    client: RpcClient | null
    loaded: readonly BotChatTreeWorker[]
    open: (worker: BotChatTreeWorker, resolvedHost?: MobileResolvedSessionHost) => void
    current: () => boolean
    showToast: (message: string) => void
    hostContext?: MobilePairedRedirectContext
  }
): void {
  if (!deps.current()) {
    return
  }
  const known =
    (worker.dispatchId && deps.loaded.find((entry) => entry.dispatchId === worker.dispatchId)) ||
    worker
  const { dispatchId } = known
  const { hostContext } = deps
  // A relayed bot can name its own SSH worker or redirect to another paired server.
  const relay =
    known.host === 'remote' &&
    hostContext?.executionHost &&
    hostContext.executionHost !== LOCAL_EXECUTION_HOST_ID
      ? { hostId: hostContext.hostId, executionHost: hostContext.executionHost }
      : undefined
  if (known.worktreeId && (known.paneKey || !dispatchId || !deps.client)) {
    deps.open(known, relay)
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
      if (!('failure' in found)) {
        const { resolvedHost, worktreeId, paneKey } = found
        deps.open({ ...known, worktreeId, paneKey }, resolvedHost ?? relay)
      } else if (deps.current()) {
        const { reason, surface, workspaceKind } = found.failure
        deps.showToast(
          mobileStructuredSessionOpenMessage(reason, known.title, surface, workspaceKind)
        )
      }
    }
  )
}
