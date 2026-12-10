import { resolvePluginChatWorkspace } from './plugin-chat-workspace'
import {
  chatIsFocused,
  runPluginChatOpen,
  unauthorized,
  type ChatOpenRequest
} from './plugin-view-chat-open-operation'
import { useAppStore } from '@/store'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type { PluginViewReply } from '../../../../../shared/plugins/view/plugin-view-protocol'

let pendingOpen:
  | { key: string; intent: AbortController; result: Promise<PluginViewReply> }
  | undefined

export async function openPluginChat(
  request: ChatOpenRequest,
  callerSignal: AbortSignal
): Promise<PluginViewReply> {
  const workspace = resolvePluginChatWorkspace(useAppStore.getState(), request.workspaceId)
  if (!workspace || workspace === 'ambiguous' || callerSignal.aborted) {
    return runPluginChatOpen(request, callerSignal, workspace, new AbortController())
  }
  const key = JSON.stringify([
    workspace.hostId,
    workspace.id,
    request.orcaSessionId,
    request.restore
  ])
  const matching = pendingOpen
  if (matching?.key === key && !matching.intent.signal.aborted) {
    try {
      const allowed = await waitForPromiseWithSignal(
        window.api.plugins.authorizeChatOpen?.(request.requestId) ?? Promise.resolve(false),
        callerSignal
      )
      if (allowed) {
        const reply = await waitForPromiseWithSignal(matching.result, callerSignal)
        if (
          reply.ok &&
          reply.chatOpen?.focused &&
          !chatIsFocused(workspace, request.orcaSessionId)
        ) {
          return {
            requestId: request.requestId,
            ok: true,
            chatOpen: { focused: false, restored: false, reason: 'superseded' }
          }
        }
        return { ...reply, requestId: request.requestId }
      }
    } catch {
      return unauthorized(request.requestId)
    }
    return unauthorized(request.requestId)
  }
  pendingOpen?.intent.abort()
  const intent = new AbortController()
  const operation = {
    key,
    intent,
    result: runPluginChatOpen(request, callerSignal, workspace, intent)
  }
  pendingOpen = operation
  try {
    return await operation.result
  } finally {
    if (pendingOpen === operation) {
      pendingOpen = undefined
    }
  }
}
