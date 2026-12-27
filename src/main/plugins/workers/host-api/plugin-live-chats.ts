import { hostSnapshotAffirmsAgentSessions } from '../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  PLUGIN_LIVE_CHAT_LIMIT,
  pluginLiveChatRow
} from '../../../../shared/plugins/workers/plugin-host-api-live-chats'
import { pluginWorkspaceId } from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { PluginHostCallError } from './plugin-host-call-scope'
import { pluginHostRpc, pluginWorkspaceSelector } from './plugin-host-runtime-call'
import type { PluginHostMethodContext } from './plugin-host-method-bind'

export type ReadChatFrame = (worktreeId: string) => Promise<RuntimeMobileSessionTabsResult>

export function projectLiveChats(
  frame: Pick<
    RuntimeMobileSessionTabsResult,
    'tabs' | 'agentSessionsUnverifiable' | 'publicationEpoch' | 'snapshotVersion'
  >
) {
  const sessions: z.infer<typeof pluginLiveChatRow>[] = []
  const seen = new Set<string>()
  let truncated = false
  for (const tab of frame.tabs) {
    if (tab.type !== 'agent-session' || seen.has(tab.sessionId)) {
      continue
    }
    const row = pluginLiveChatRow.safeParse({
      sessionId: tab.sessionId,
      agent: tab.agent,
      title: tab.title ? sliceAtCodeUnitLimit(tab.title, 512) : null,
      state: tab.chatStatus?.state ?? null
    })
    if (!row.success) {
      continue
    }
    if (sessions.length === PLUGIN_LIVE_CHAT_LIMIT) {
      truncated = true
      break
    }
    seen.add(tab.sessionId)
    sessions.push(row.data)
  }
  return { sessions, truncated, unverifiable: !hostSnapshotAffirmsAgentSessions(frame) }
}

const resolvedWorkspace = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      id: z.string(),
      hostId: z.string().optional(),
      identity: z.object({ key: z.string() }).optional()
    })
  })
)

export async function listPluginLiveChats(
  workspaceId: string,
  { services, scope }: PluginHostMethodContext
) {
  const { worktree } = resolvedWorkspace.parse(
    await pluginHostRpc(services)(
      'worktree.show',
      {
        worktree: pluginWorkspaceSelector(workspaceId),
        matchFolderWorkspaces: true
      },
      scope.signal ? { signal: scope.signal } : {}
    )
  )
  if (!services.readChatTabFrame || worktree.hostId !== 'local') {
    throw new PluginHostCallError(
      'unavailable',
      'Live chat tabs are available only for a verified workspace on this host'
    )
  }
  // A layout frame is keyed by raw worktree, so refuse ambiguous twins even for a qualified selector.
  if (workspaceId.startsWith('identity:')) {
    const raw = resolvedWorkspace.parse(
      await pluginHostRpc(services)(
        'worktree.show',
        {
          worktree: pluginWorkspaceSelector(worktree.id),
          matchFolderWorkspaces: true
        },
        scope.signal ? { signal: scope.signal } : {}
      )
    )
    if (raw.worktree.hostId !== 'local' || raw.worktree.identity?.key !== worktree.identity?.key) {
      throw new PluginHostCallError(
        'unavailable',
        'The chat layout cannot distinguish these workspaces'
      )
    }
  }
  const frame = await services.readChatTabFrame(worktree.id)
  if (frame.worktree !== worktree.id) {
    throw new PluginHostCallError('unavailable', 'The chat layout does not match this workspace')
  }
  return {
    workspaceId: pluginWorkspaceId({ id: worktree.id, identityKey: worktree.identity?.key }),
    hostId: 'local' as const,
    ...projectLiveChats(frame)
  }
}
