import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  mobileAgentHostKey,
  UNRESOLVED_MOBILE_AGENT_HOST
} from '../../agents/mobile-agent-host-context'
import type { MobileSessionRouteParams } from '../../session/mobile-session-route'
import type { MobileGroupRoomTarget } from '../../session/native-chat/agent-session/mobile-group-member-room'
import { mobileStructuredSessionOpenMessage } from '../../session/native-chat/agent-session/mobile-structured-session-open-message'
import type { WorkerOrigin } from '../../session/native-chat/agent-session/mobile-worker-peer'
import { openMobileWorkerSession } from '../../session/native-chat/agent-session/open-mobile-worker-session'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

function localWorker(worker: BotChatTreeWorker) {
  return (
    worker.host !== 'remote' &&
    (!worker.hostId || parseExecutionHostId(worker.hostId)?.kind === 'local')
  )
}

/** A remote pane's runtime alias alone cannot prove which server still owns it. */
export function openBotItemWorker(
  worker: BotChatTreeWorker,
  deps: WorkerOrigin & {
    client: RpcClient | null
    loaded: readonly BotChatTreeWorker[]
    open: (target: MobileSessionRouteParams) => void
    room: (room: MobileGroupRoomTarget, directHostId?: string) => void
    current: () => boolean
    showToast: (message: string) => void
  }
): void {
  if (!deps.current()) {
    return
  }
  const known =
    (worker.dispatchId && deps.loaded.find((entry) => entry.dispatchId === worker.dispatchId)) ||
    worker
  const { dispatchId, worktreeId, paneKey } = known
  const { hostId, executionHost, client } = deps
  const local = localWorker(worker) && localWorker(known)
  if (local && worktreeId && (paneKey || !dispatchId || !client)) {
    deps.open({ hostId, executionHost, worktreeId, paneKey })
    return
  }
  if (!dispatchId || !client) {
    const location = parseExecutionHostId(known.hostId)
    if (
      !dispatchId &&
      known.note === 'handed-over' &&
      worktreeId &&
      location?.kind === 'runtime' &&
      (!executionHost || executionHost === LOCAL_EXECUTION_HOST_ID)
    ) {
      deps.open({ hostId, executionHost: location.id, worktreeId, paneKey })
    } else if (!local) {
      deps.showToast(
        mobileStructuredSessionOpenMessage(
          'unreachable',
          known.title,
          undefined,
          undefined,
          undefined,
          UNRESOLVED_MOBILE_AGENT_HOST
        )
      )
    }
    return
  }
  void openMobileWorkerSession(
    { ...deps, client },
    {
      kind: 'sender',
      party: { address: `dispatch:${dispatchId}`, terminalHandle: null, orcaSessionId: null },
      messageIds: []
    }
  ).then((found) => {
    if (!deps.current()) {
      return
    }
    if ('session' in found) {
      deps.open(found.session)
    } else if ('room' in found) {
      deps.room(found.room, found.directHostId)
    } else {
      const { reason, surface, workspaceKind } = found.failure
      deps.showToast(
        mobileStructuredSessionOpenMessage(
          reason,
          known.title,
          surface,
          workspaceKind,
          undefined,
          found.hostScope ??
            (found.redirected
              ? UNRESOLVED_MOBILE_AGENT_HOST
              : (client.getHostScope?.() ?? mobileAgentHostKey(hostId, executionHost)))
        )
      )
    }
  })
}
