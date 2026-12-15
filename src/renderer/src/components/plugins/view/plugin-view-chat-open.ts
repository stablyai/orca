import { resolvePluginChatWorkspace } from './plugin-chat-workspace'
import { watchPluginChatOpen } from './plugin-chat-open-intent'
import {
  authorizePluginChatOpen,
  chatIsFocused,
  runPluginChatOpen,
  superseded,
  unauthorized,
  type ChatOpenRequest
} from './plugin-view-chat-open-operation'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { PluginViewReply } from '../../../../../shared/plugins/view/plugin-view-protocol'

type PendingOpen = {
  key: string
  intent: ReturnType<typeof watchPluginChatOpen>
  result: Promise<PluginViewReply>
}

let pendingOpen: PendingOpen | undefined

export async function openPluginChat(
  request: ChatOpenRequest,
  callerSignal: AbortSignal
): Promise<PluginViewReply> {
  const workspace = resolvePluginChatWorkspace(useAppStore.getState(), request.workspaceId)
  if (
    !workspace ||
    workspace === 'ambiguous' ||
    workspace.hostId !== LOCAL_EXECUTION_HOST_ID ||
    callerSignal.aborted
  ) {
    return runPluginChatOpen(request, callerSignal, workspace)
  }
  const key = JSON.stringify([
    workspace.hostId,
    workspace.id,
    request.orcaSessionId,
    request.restore
  ])
  let operation = pendingOpen
  if (operation?.key === key && !operation.intent.signal.aborted) {
    const { intent, result: predecessor } = operation
    const signal = AbortSignal.any([callerSignal, intent.signal])
    operation.result = (async () => {
      try {
        // Keep the predecessor in the queue even when this caller cancels.
        const reply = await waitForPromiseWithSignal(predecessor, intent.signal)
        signal.throwIfAborted()
        if (!reply.ok && reply.code === 'chat_open_unauthorized') {
          return await runPluginChatOpen(request, callerSignal, workspace, intent)
        }
        const allowed = await authorizePluginChatOpen(request.requestId, signal)
        signal.throwIfAborted()
        if (!allowed) {
          return unauthorized(request.requestId)
        }
        if (
          reply.ok &&
          reply.chatOpen?.focused &&
          !chatIsFocused(workspace, request.orcaSessionId)
        ) {
          return superseded(request.requestId)
        }
        return { ...reply, requestId: request.requestId }
      } catch {
        return !callerSignal.aborted && intent.signal.aborted
          ? superseded(request.requestId)
          : unauthorized(request.requestId)
      }
    })()
  } else {
    pendingOpen?.intent.cancel()
    const intent = watchPluginChatOpen(workspace, request.orcaSessionId)
    operation = {
      key,
      intent,
      result: runPluginChatOpen(request, callerSignal, workspace, intent)
    }
    pendingOpen = operation
  }
  const { result } = operation
  const finish = () => {
    if (operation.result === result) {
      operation.intent.stop()
      if (pendingOpen === operation) {
        pendingOpen = undefined
      }
    }
  }
  void result.then(finish, finish)
  try {
    return await waitForPromiseWithSignal(result, callerSignal)
  } catch {
    return unauthorized(request.requestId)
  }
}
