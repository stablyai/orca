// `agentSession.focus` — shows an open chat's workspace and selects its tab, as `terminal.focus` does a
// terminal's. `navigated` is false when the tab is not open, no window took it, or a newer focus won.

import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { FocusParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-focus-params'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '#shared/agent-conversations/agent-conversation-contracts'
import { resolveAgentConversation } from '../../../../agent-conversations/agent-conversation-address'
import { AgentConversationRefusal } from '../../../../agent-conversations/agent-conversation-refusal'
import { resolveLineageRunningSession } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'

export const STRUCTURED_AGENT_SESSION_FOCUS_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentSession.focus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: FocusParams,
    handler: async (params, { runtime, clientKind, plugin }) => {
      const resolved = await resolveAgentConversation(runtime, params.sessionId)
      if (resolved.kind !== 'chat') {
        throw new AgentConversationRefusal(
          AGENT_CONVERSATION_REFUSAL_CODES.terminalUnsupported,
          `${params.sessionId} is a terminal agent, which has no chat tab. Use \`orca terminal switch\` for it.`
        )
      }
      // After /clear the conversation runs in a newer session, whose tab is the one to show.
      const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
      const open = running.kind === 'unverifiable' ? null : running
      const worktreeId = open?.record.location.workspaceId ?? null
      const navigateHost = navigationTargetsHost(
        resolveRuntimeNavigationTarget({ navigation: params.navigation, clientKind })
      )
      const navigated =
        open !== null &&
        navigateHost &&
        (await runtime.parts.chats.focusStructuredAgentSessionTab(
          open.record.location.workspaceId,
          open.sessionId,
          // A plugin disabled while this waited behind another focus must not move the window.
          plugin?.assertActive
        ))
      return { focus: { sessionId: resolved.orcaSessionId, worktreeId, navigated } }
    }
  })
]
