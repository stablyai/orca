import {
  SHARE_BY_ATTACHMENT,
  SHARE_BY_SESSION,
  SHARE_SELF
} from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// Store client chat attachments on this host under the structured-session gate, separate from session-host access.
// Negotiate attachments.v1; older hosts return method_not_found.

import { defineMethod, defineStreamingMethod, type RpcContext } from '../../../core'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from '../creation/structured-agent-session-gate'
import {
  AttachmentReadParams,
  AttachmentTextReadParams,
  AttachmentUploadAppendParams,
  AttachmentUploadIdParams,
  AttachmentUploadStartParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-attachment-params'
import { remoteFileContentBudget } from '../../files/files-remote-content-budget'
import { isRemoteExecutionHostPtyId } from '../../../../../../shared/execution-host/remote-execution-host-pty-id'
import type { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import { getAgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { receiveAttachmentUploadStream } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-upload-stream-receiver'
import { AGENT_SESSION_ATTACHMENT_STREAM_METHOD } from '../../../../../../shared/agent-session/agent-session-attachment-upload-stream'
import { ownerActor } from '../../bots-items-owner-person'
import { resolveItem } from '../../bots-items-write-support'

async function requireStore(
  ctx: RpcContext
): Promise<{ store: AgentSessionAttachmentStore; callerKey: string }> {
  await requireInstalledStructuredHost(ctx)
  const store = getAgentSessionAttachmentStore()
  if (!store) {
    throw new Error('Chat attachments are not available on this host')
  }
  return { store, callerKey: structuredCallerFor(ctx).callerKey }
}

export const STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS = [
  defineMethod({
    name: 'agentSessionAttachment.readTextChunk',
    permission: 'workspace',
    share: SHARE_BY_ATTACHMENT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AttachmentTextReadParams,
    handler: async (params, ctx) => {
      const { store } = await requireStore(ctx)
      return store.readTextChunk(params, remoteFileContentBudget(ctx.clientKind, ctx.requestId))
    }
  }),
  defineMethod({
    name: 'agentSessionAttachment.uploadStart',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    // A file the phone attaches is stored on this host; the agent sees only the host path.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AttachmentUploadStartParams,
    handler: async (params, ctx) => {
      if ('item' in params) {
        ownerActor(ctx)
        const { runtime } = ctx
        const item = await resolveItem(runtime.botItems.store(), params.item)
        if (!runtime.bots.list().some((bot) => bot.id === item.ownerBotId)) {
          throw new Error('The bot that owns this item is gone')
        }
        const { store, callerKey } = await requireStore(ctx)
        return store.stageUpload({ callerKey, name: params.name, byteLength: params.byteLength })
      }
      if ('terminal' in params) {
        // A terminal-backed chat's file lands in the same store; the agent reads it by path.
        const ptyId = ctx.runtime.resolveLeafForHandle(params.terminal)?.ptyId
        if (!ptyId) {
          throw new Error('This terminal is not on this host')
        }
        // The store is on this computer; an agent on an SSH or remote host could not read the path.
        if (isRemoteExecutionHostPtyId(ptyId)) {
          throw new Error('Files can’t be attached to a terminal on another machine yet')
        }
        // The returned path is this host's; a WSL agent would need it translated to its own mount.
        if (ctx.runtime.isLocalWslPty(ptyId)) {
          throw new Error('Files can’t be attached to a WSL terminal yet')
        }
        const { store, callerKey } = await requireStore(ctx)
        return store.stageUpload({ callerKey, name: params.name, byteLength: params.byteLength })
      }
      const { store, callerKey } = await requireStore(ctx)
      return store.startUpload({ callerKey, ...params })
    }
  }),
  defineMethod({
    name: 'agentSessionAttachment.uploadAppend',
    permission: 'workspace',
    share: SHARE_SELF,
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: AttachmentUploadAppendParams,
    handler: async (params, ctx) => {
      const { store, callerKey } = await requireStore(ctx)
      return store.appendChunk({ callerKey, ...params })
    }
  }),
  defineMethod({
    name: 'agentSessionAttachment.uploadCommit',
    permission: 'workspace',
    share: SHARE_SELF,
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: AttachmentUploadIdParams,
    handler: async (params, ctx) => {
      const { store, callerKey } = await requireStore(ctx)
      return store.commitUpload({ callerKey, uploadId: params.uploadId })
    }
  }),
  defineStreamingMethod({
    name: AGENT_SESSION_ATTACHMENT_STREAM_METHOD,
    permission: 'workspace',
    share: SHARE_SELF,
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: AttachmentUploadIdParams,
    handler: async ({ uploadId }, ctx, emit) => {
      const { registerBinaryMessageHandler, signal } = ctx
      if (!registerBinaryMessageHandler) {
        throw new Error('Uploading an attachment needs a binary connection.')
      }
      const { store, callerKey } = await requireStore(ctx)
      await receiveAttachmentUploadStream(
        store,
        { uploadId, callerKey },
        {
          emit,
          registerBinaryMessageHandler,
          signal
        }
      )
    }
  }),
  defineMethod({
    name: 'agentSessionAttachment.uploadAbort',
    permission: 'workspace',
    share: SHARE_SELF,
    callers: { phone: 'execution-host', teammate: { class: 'own', hostWindow: 'none' } },
    params: AttachmentUploadIdParams,
    handler: async (params, ctx) => {
      const { store, callerKey } = await requireStore(ctx)
      return store.abortUpload({ callerKey, uploadId: params.uploadId })
    }
  }),
  defineMethod({
    name: 'agentSessionAttachment.read',
    permission: 'workspace',
    share: SHARE_BY_ATTACHMENT,
    // Stored images come back as previews when the phone has no copy of its own.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AttachmentReadParams,
    handler: async (params, ctx) => {
      const { store } = await requireStore(ctx)
      // Bound remote replies or outbound-budget overflow closes the socket.
      return store.readPreview(params.path, remoteFileContentBudget(ctx.clientKind, ctx.requestId))
    }
  })
]
