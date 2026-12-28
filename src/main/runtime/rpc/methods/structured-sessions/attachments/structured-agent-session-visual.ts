import { SHARE_BY_SESSION } from '#shared/bots/sharing/bot-share-rpc-methods'
// Resolve readVisual scratch roots from host records; clients supply only session id/bare name.
// Older hosts lack the method (mobile may see forbidden); clients show unavailable.

import { runAsWslMovedChat } from '../../../../../wsl/host-lifecycle/wsl-moved-chat-scope'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  ReadVisualImageParams,
  ReadVisualParams,
  type AgentSessionReadVisualImageResult,
  type AgentSessionReadVisualResult
} from '#shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import { remoteRpcContentBudget } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'
import { nativeChatScratchFolderFor } from '../../../../../native-chat/conversation-files/native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import { readNativeChatVisualFile } from '../../../../../native-chat/conversation-files/native-chat-visual-file-read'
import { readNativeChatVisualImageFile } from '../../../../../native-chat/conversation-files/native-chat-visual-image-read'
import { defineMethod, type RpcContext } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { resolveChatScratchSelectorFolder } from '../../../../files/chat-scratch-file-root'

// Room in a reply for its fields besides the image's base64.
const IMAGE_REPLY_FIELDS_BYTES = 512
// Bound fork lineage walks so deep or malformed chains cannot spin.
const MAX_FORK_LINEAGE_DEPTH = 16

const OWNER_ANCESTOR_SCOPES = new Set(['owner', 'runtime-paired', 'mobile'])
/** Fail-closed owner allowlist: only owner/paired-desktop/mobile callers walk fork ancestors. */
const allowsForkAncestorFallback = (scope: RpcContext['callerScope']): boolean =>
  scope === undefined || OWNER_ANCESTOR_SCOPES.has(scope.kind)

/** The session's scratch folder, plus local fork ancestors for owner callers only. */
async function visualFolders(
  ctx: RpcContext,
  sessionId: string,
  includeAncestors: boolean
): Promise<string[] | { ok: false; error: 'session_not_found' | 'unsupported_location' }> {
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
  const stateDirectory = getProfileUserDataPath()
  const folders = [nativeChatScratchFolderFor(stateDirectory, sessionId)]
  if (!includeAncestors) {
    return folders
  }
  const visited = new Set<string>([sessionId])
  let ancestorId = record.forkedFrom?.sessionId
  while (ancestorId && !visited.has(ancestorId) && folders.length < MAX_FORK_LINEAGE_DEPTH) {
    visited.add(ancestorId)
    const ancestor = host.deps.store.getConversation(ancestorId)
    if (
      !ancestor ||
      ancestor.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
      ancestor.location.wslDistro
    ) {
      break
    }
    folders.push(nativeChatScratchFolderFor(stateDirectory, ancestorId))
    ancestorId = ancestor.forkedFrom?.sessionId
  }
  return folders
}

export const STRUCTURED_AGENT_SESSION_VISUAL_METHODS = [
  defineMethod({
    name: 'agentSession.readVisual',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    // One visual from the chat's own scratch folder, for the transcript's `::orca-visual` lines.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ReadVisualParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualResult> => {
      const folders = await visualFolders(
        ctx,
        params.sessionId,
        allowsForkAncestorFallback(ctx.callerScope)
      )
      if (!Array.isArray(folders)) {
        return folders
      }
      let last: AgentSessionReadVisualResult = { ok: false, error: 'not_found' }
      for (const folder of folders) {
        const includeLocalAudio =
          params.includeLocalAudio === true &&
          folder === folders[0] &&
          ctx.caller?.kind === 'desktop' &&
          !ctx.plugin &&
          (!ctx.callerScope || ctx.callerScope.kind === 'owner')
        last = await readNativeChatVisualFile(
          folder,
          params.file,
          params.knownRevision,
          includeLocalAudio
        )
        if (last.ok || last.error !== 'not_found') {
          return last
        }
      }
      return last
    }
  }),
  defineMethod({
    name: 'agentSession.readVisualImage',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    // An image a visual names by path, inlined by the phone.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ReadVisualImageParams,
    handler: async (params, ctx): Promise<AgentSessionReadVisualImageResult> => {
      const resolved = params.sessionId
        ? await visualFolders(
            ctx,
            params.sessionId,
            allowsForkAncestorFallback(ctx.callerScope) && params.sharedCopy !== true
          )
        : ((await resolveChatScratchSelectorFolder(params.scratchFolder ?? '')) ?? {
            ok: false as const,
            error: 'session_not_found' as const
          })
      if (typeof resolved === 'object' && !Array.isArray(resolved)) {
        return resolved
      }
      const folders = Array.isArray(resolved) ? resolved : [resolved]
      // Remote replies are capped, so large images go in pages; local callers take one.
      const budget =
        ctx.clientKind && ctx.requestId ? remoteRpcContentBudget(ctx.requestId) : undefined
      const scratchOnly =
        params.sharedCopy === true ||
        (ctx.callerScope?.kind === 'bot-share' && !ctx.callerScope.workspaceTier)
      const windowBytes =
        budget === undefined ? undefined : Math.floor((budget - IMAGE_REPLY_FIELDS_BYTES) / 4) * 3
      const store = ctx.runtime.requireStore()
      const location =
        params.sessionId === undefined
          ? undefined
          : (await requireInstalledStructuredHost(ctx)).deps.store.getConversation(params.sessionId)
              ?.location
      const isAbsoluteSrc = /^(?:file:\/\/|[A-Za-z]:[\\/]|\/)/i.test(params.src)
      let last: AgentSessionReadVisualImageResult = { ok: false, error: 'not_found' }
      for (const folder of folders) {
        last = await runAsWslMovedChat(location, () =>
          readNativeChatVisualImageFile({ ...params, folder, store, scratchOnly, windowBytes })
        )
        if (last.ok || last.error !== 'not_found' || (isAbsoluteSrc && !scratchOnly)) {
          return last
        }
      }
      return last
    }
  })
]
