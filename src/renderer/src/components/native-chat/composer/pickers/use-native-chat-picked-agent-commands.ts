import { AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  COMMAND_MENU_QUERY_ATTEMPTS,
  startAgentSessionCommandMenuQuery
} from '../../../../../../shared/agent-session/requests/agent-session-command-menu-query'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

type PickedScope = {
  target: RuntimeClientTarget
  sessionId: string
  pickedAgent: Pick<StructuredAgentSessionTargetSelection, 'agent' | 'permissionMode'>
}

/** The pending pick has no session subscription. Its menu reads the execution host directly. */
export function useNativeChatPickedAgentCommands(
  target: RuntimeClientTarget | undefined,
  sessionId: string | undefined,
  pick: StructuredAgentSessionTargetSelection | undefined,
  commandDrafted: boolean
) {
  const [open, setOpen] = useState(false)
  const agent = pick?.agent
  const permissionMode = pick?.permissionMode
  const capability = useStructuredAgentSessionHostCapabilityState(
    agent && target?.kind === 'environment' ? target : null,
    AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
    true
  )
  const scope = useMemo(
    (): PickedScope | undefined =>
      agent && sessionId && target && (target.kind === 'local' || capability === 'supported')
        ? { target, sessionId, pickedAgent: { agent, permissionMode } }
        : undefined,
    [agent, capability, permissionMode, sessionId, target]
  )
  // Kept while the menu is closed: Send classifies the draft against the pick's last answer.
  const [reply, setReply] = useState<{
    scope: PickedScope
    result?: AgentSessionCommandsResult
    failed?: boolean
  }>()
  // Answers land for the pick that asked, even after the menu closes, so a fast Send still has one.
  const live = useRef<PickedScope | undefined>(undefined)
  const read = useCallback(async (asked: PickedScope): Promise<AgentSessionCommandsResult> => {
    const result = await callStructuredAgentSession<AgentSessionCommandsResult>(
      asked.target,
      'agentSession.commands',
      { sessionId: asked.sessionId, pickedAgent: asked.pickedAgent }
    )
    if (live.current === asked) {
      setReply({ scope: asked, result })
    }
    return result
  }, [])
  useEffect(() => {
    live.current = scope
  }, [scope])
  // One read per pick, so a pasted command sends against the pick's list without the menu
  // opening. A pick restored with the chat waits for a drafted command, so hidden chats read nothing.
  const asked = useRef<PickedScope | undefined>(undefined)
  const restoredAgent = useRef(agent)
  useEffect(() => {
    if (scope && asked.current !== scope && (commandDrafted || agent !== restoredAgent.current)) {
      asked.current = scope
      read(scope).catch(() => {})
    }
  }, [agent, commandDrafted, read, scope])
  useEffect(() => {
    if (!scope || !open) {
      return
    }
    const run = { failures: 0 }
    setReply((previous) =>
      previous?.scope === scope && previous.failed ? { ...previous, failed: false } : previous
    )
    const query = startAgentSessionCommandMenuQuery(
      async () => {
        try {
          const result = await read(scope)
          run.failures = 0
          return result
        } catch (error) {
          // Only the query's last attempt stops checking; an earlier answer stays shown.
          run.failures += 1
          if (run.failures >= COMMAND_MENU_QUERY_ATTEMPTS && live.current === scope) {
            setReply((previous) =>
              previous?.scope === scope ? { ...previous, failed: true } : { scope, failed: true }
            )
          }
          throw error
        }
      },
      () => {}
    )
    return () => query.dispose()
  }, [open, read, scope])
  const own = reply?.scope === scope ? reply : undefined
  const answer = own?.result
  return {
    commands: answer?.commands,
    checking: open && !!scope && !own?.failed && (!answer || answer.commandsPending === true),
    setOpen
  }
}
