import { AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { useEffect, useMemo, useState } from 'react'
import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { startAgentSessionCommandMenuQuery } from '../../../../../../shared/agent-session/requests/agent-session-command-menu-query'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

/** The pending pick has no session subscription. Its menu reads the execution host directly. */
export function useNativeChatPickedAgentCommands(
  target: RuntimeClientTarget | undefined,
  sessionId: string | undefined,
  pick: StructuredAgentSessionTargetSelection | undefined
) {
  const [open, setOpen] = useState(false)
  const agent = pick?.agent
  const permissionMode = pick?.permissionMode
  const capability = useStructuredAgentSessionHostCapabilityState(
    open && agent && target?.kind === 'environment' ? target : null,
    AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
    true
  )
  const scope = useMemo(
    () =>
      open &&
      agent &&
      sessionId &&
      target &&
      (target.kind === 'local' || capability === 'supported')
        ? { target, sessionId, pickedAgent: { agent, permissionMode } }
        : undefined,
    [agent, capability, open, permissionMode, sessionId, target]
  )
  const [reply, setReply] = useState<{
    scope: NonNullable<typeof scope>
    result: AgentSessionCommandsResult
  }>()
  useEffect(() => {
    if (!scope) {
      return
    }
    let current = true
    const accept = (result: AgentSessionCommandsResult) => {
      if (current) {
        setReply({ scope, result })
      }
    }
    const query = startAgentSessionCommandMenuQuery(async () => {
      try {
        return await callStructuredAgentSession<AgentSessionCommandsResult>(
          scope.target,
          'agentSession.commands',
          { sessionId: scope.sessionId, pickedAgent: scope.pickedAgent }
        )
      } catch (error) {
        accept({})
        throw error
      }
    }, accept)
    return () => {
      current = false
      query.dispose()
      setReply(undefined)
    }
  }, [scope])
  const answer = reply?.scope === scope ? reply?.result : undefined
  return {
    commands: answer?.commands,
    checking: !!scope && (!answer || answer.commandsPending === true),
    setOpen
  }
}
