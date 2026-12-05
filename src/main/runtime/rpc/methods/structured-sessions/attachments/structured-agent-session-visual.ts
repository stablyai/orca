import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
// Resolve readVisual scratch roots from host records; clients supply only session id/bare name.
// Older hosts lack the method (mobile may see forbidden); clients show unavailable.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  ReadVisualImageParams,
  ReadVisualParams,
  type AgentSessionReadVisualImageResult,
  type AgentSessionReadVisualResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import { remoteRpcContentBudget } from '../../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import { readNativeChatVisualFile } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { readNativeChatVisualImageFile } from '../../../../../native-chat/conversation-files/native-chat-visual-image-read'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { resolveChatScratchSelectorFolder } from '../../../../files/chat-scratch-file-root'

// Room in a reply for its fields besides the image's base64.
const IMAGE_REPLY_FIELDS_BYTES = 512

/** The session's scratch folder, or why this host can't read it. */
async function visualFolder(
  ctx: RpcContext,
  sessionId: string
): Promise<string | { ok: false; error: 'session_not_found' | 'unsupported_location' }> {
  const host = await requireInstalledStructuredHost(ctx)
  const record = host.deps.store.getConversation(sessionId)
  if (!record) {
    return { ok: false, error: 'session_not_found' }
  }
  // Only host-local structured sessions have scratch folders this process can read.
  if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID || record.location.wslDistro) {
    return { ok: false, error: 'unsupported_location' }
  }
  // The same state directory the chat host and its journal are opened in on this process.
  return nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId)
}

export const STRUCTURED_AGENT_SESSION_VISUAL_METHODS = [
  defineMethod({
    name: 'agentSession.readVisual',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualResult> => {
      const folder = await visualFolder(ctx, params.sessionId)
      return typeof folder === 'string'
        ? readNativeChatVisualFile(folder, params.file, params.knownRevision)
        : folder
    }
  }),
  defineMethod({
    name: 'agentSession.readVisualImage',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: ReadVisualImageParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualImageResult> => {
      const folder = params.sessionId
        ? await visualFolder(ctx, params.sessionId)
        : ((await resolveChatScratchSelectorFolder(params.scratchFolder ?? '')) ?? {
            ok: false as const,
            error: 'session_not_found' as const
          })
      if (typeof folder !== 'string') {
        return folder
      }
      // Remote replies are capped, so large images go in pages; local callers take one.
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      return readNativeChatVisualImageFile({
        ...params,
        folder,
        store: ctx.runtime.requireStore(),
        // A published copy, or a chats-only teammate, gets the chat's own folder, never other host files.
        scratchOnly:
          params.sharedCopy === true ||
          (ctx.callerScope?.kind === 'bot-share' && !ctx.callerScope.workspaceTier),
        windowBytes:
          budget === undefined ? undefined : Math.floor((budget - IMAGE_REPLY_FIELDS_BYTES) / 4) * 3
      })
    }
  })
]
