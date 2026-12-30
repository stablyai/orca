import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { startAgentSessionCommandMenuQuery } from '../../../../../../shared/agent-session/requests/agent-session-command-menu-query'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

type PickedScope = {
  target: RuntimeClientTarget
  sessionId: string
  pickedAgent: Pick<StructuredAgentSessionTargetSelection, 'agent' | 'permissionMode'>
}

/** The chat's harness switch: where it runs, and whether it is a bot chat that may switch early. */
type PickedAgentChat = { target?: RuntimeClientTarget; allowProviderSwitch?: boolean }

/** The pending pick has no session subscription. Its menu reads the execution host directly. */
export function useNativeChatPickedAgentCommands(
  chat: PickedAgentChat | null | undefined,
  sessionId: string | undefined,
  pick: StructuredAgentSessionTargetSelection | undefined,
  commandDrafted: boolean
) {
  const target = chat?.target
  // A bot chat may pick another agent before the release, on a host that takes bots.chat.setAgent.
  const botChat = chat?.allowProviderSwitch === true
  const [open, setOpen] = useState(false)
  const agent = pick?.agent
  const permissionMode = pick?.permissionMode
  const capability = useStructuredAgentSessionHostCapabilityState(
    agent && target?.kind === 'environment' ? target : null,
    AGENT_SESSION_PICKED_AGENT_COMMANDS_CAPABILITY,
    true
  )
  // That host lists a bot chat's picked-agent commands before it advertises the general capability.
  const botCapability = useStructuredAgentSessionHostCapabilityState(
    agent && botChat && target?.kind === 'environment' ? target : null,
    BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY,
    true
  )
  const hostLists =
    target?.kind === 'local' || capability === 'supported' || botCapability === 'supported'
  const scope = useMemo(
    (): PickedScope | undefined =>
      agent && sessionId && target && hostLists
        ? { target, sessionId, pickedAgent: { agent, permissionMode } }
        : undefined,
    [agent, hostLists, permissionMode, sessionId, target]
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
    // A saved pick's permission mode is any text; the host refuses one it does not know.
    const result = await callStructuredAgentSession<RpcResultByMethod['agentSession.commands']>(
      asked.target,
      'agentSession.commands',
      {
        sessionId: asked.sessionId,
        pickedAgent: asked.pickedAgent
      } satisfies RpcSendParamsExcept<'agentSession.commands', 'pickedAgent'>
    )
    if (live.current === asked) {
      setReply({ scope: asked, result })
    }
    return result
  }, [])
  useEffect(() => {
    live.current = scope
  }, [scope])
  // One read per pick once a command is drafted, so a pasted one sends against the pick's list
  // without the menu opening; a pick on an idle or hidden chat reads nothing.
  const asked = useRef<PickedScope | undefined>(undefined)
  useEffect(() => {
    if (scope && commandDrafted && asked.current !== scope) {
      asked.current = scope
      read(scope).catch(() => {})
    }
  }, [commandDrafted, read, scope])
  useEffect(() => {
    if (!scope || !open) {
      return
    }
    setReply((previous) =>
      previous?.scope === scope && previous.failed ? { ...previous, failed: false } : previous
    )
    // Failed or still-pending reads keep checking until the query gives up; an earlier answer stays shown.
    const query = startAgentSessionCommandMenuQuery(
      () => read(scope),
      () => {},
      () => {
        if (live.current === scope) {
          setReply((previous) =>
            previous?.scope === scope ? { ...previous, failed: true } : { scope, failed: true }
          )
        }
      }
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
