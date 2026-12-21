// Where an item's linked worker is, by its Dispatch: the host finds it (reopening a terminal Orca closed),
// so a worker opens even when the Chats tree hasn't loaded its page.
import { structuredSessionOpenFailure } from '../../../../src/shared/agent-session/view/open-structured-agent-session'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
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

/** Opens a worker at its known pane; a chat worker, or one with no place loaded, where the host finds its
 *  Dispatch (its chat, a `/clear` successor's, or a reopened terminal). */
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
  const origin = hostContext
    ? { hostId: hostContext.hostId, executionHost: hostContext.executionHost }
    : undefined
  if (origin?.executionHost === LOCAL_EXECUTION_HOST_ID) {
    origin.executionHost = undefined
  }
  const workerHost = canonicalExecutionHostId(known.hostId)
  const onOrigin =
    !origin ||
    !known.hostId ||
    workerHost === LOCAL_EXECUTION_HOST_ID ||
    (workerHost !== null && workerHost === canonicalExecutionHostId(origin.executionHost))
  if (onOrigin && known.worktreeId && (known.paneKey || !dispatchId || !deps.client)) {
    deps.open(known, origin)
    return
  }
  if (!deps.client || !dispatchId) {
    if (
      known.note === 'handed-over' &&
      known.worktreeId &&
      !origin?.executionHost &&
      parseExecutionHostId(workerHost)?.kind === 'runtime'
    ) {
      deps.open(known)
    } else if (!onOrigin) {
      deps.showToast(mobileStructuredSessionOpenMessage('unreachable', known.title))
    }
    return
  }
  void locateBotItemWorker(deps.client, dispatchId, deps.current, deps.hostContext).then(
    (found) => {
      if (!deps.current() || 'superseded' in found) {
        return
      }
      if (!('failure' in found)) {
        const { resolvedHost, worktreeId, paneKey } = found
        deps.open({ ...known, worktreeId, paneKey }, resolvedHost ?? origin)
      } else if (deps.current()) {
        const { reason, surface, workspaceKind } = found.failure
        deps.showToast(
          mobileStructuredSessionOpenMessage(reason, known.title, surface, workspaceKind)
        )
      }
    }
  )
}
