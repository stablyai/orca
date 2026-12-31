import { createHash } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { pluginChatToolSchema } from '#shared/plugins/events/plugin-events'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeEvents } from '../../runtime/events/runtime-events-contract'
import {
  worktreeHostIdentity,
  type WorktreeMetaIdentitySource
} from '../../persistence/worktree-meta-host-identity'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import type { PluginService } from '../plugin-service'
import { pluginListedWorkspaceId } from '../workers/host-api/plugin-workspace-projection'

export function createPluginToolForwarder(
  service: PluginService,
  store: WorktreeMetaIdentitySource
): NonNullable<RuntimeEvents['onChatToolCompletions']> {
  // A reconnect can replay a running revision before repeating its end.
  const recent = new BoundedMap<string, true>({ maxEntries: 512 })
  return (chat, epoch, tools) => {
    const { agent, sessionId: chatId } = chat
    if ((agent !== 'codex' && agent !== 'pi') || !service.wantsEvent('agent.tool.completed')) {
      return
    }
    const id = normalizeWorkspaceSessionKeyToWorkspaceId(toWireWorkspaceId(chat.workspaceId))
    const hostId = normalizeExecutionHostId(chat.hostId)
    const { identityKey } = hostId ? worktreeHostIdentity(store, id, hostId) : {}
    const listed = pluginListedWorkspaceId({ id, identityKey })
    const workspaceId =
      listed && (listed === `identity:${identityKey}` || /^folder:[\w.-]+$/.test(listed))
        ? listed
        : undefined
    for (const { itemId, turnItemId, attempt, name, sequence, index, outcome, exitCode } of tools) {
      // Provider keys can embed arbitrary text and recur in another chat.
      const callId = createHash('sha256')
        .update(JSON.stringify([chatId, epoch, agent, turnItemId, attempt, itemId]))
        .digest('hex')
      if (recent.has(callId)) {
        continue
      }
      recent.set(callId, true)
      try {
        service.emitEvent('agent.tool.completed', {
          agent,
          chatId,
          callId,
          cursor: { epoch, sequence, index },
          ...(workspaceId ? { workspaceId } : {}),
          tool: pluginChatToolSchema.safeParse(name).data ?? 'other',
          outcome,
          ...(exitCode === undefined ? {} : { exitCode })
        })
      } catch {
        // A closed panel must not interrupt the rest of a committed batch.
      }
    }
  }
}
