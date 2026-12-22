import { createContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { namedSubagents } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import { readStructuredSubagentAssignment } from '@/runtime/native-chat/journal/structured-agent-session-subagent-assignment'

export const NativeChatRecoveredSubagentAssignment = createContext<{
  agentId: string
  prompt: string
} | null>(null)

/** Opening one child requests only its verified assignment; the host persists it for every reader. */
export function NativeChatSubagentAssignmentProvider({
  agentId,
  sessionId,
  target,
  journalItems,
  roster,
  children
}: {
  agentId: string
  sessionId: string | null
  target: RuntimeClientTarget | undefined
  journalItems: readonly AgentJournalRenderItem[] | undefined
  roster: StructuredAgentSubagentRoster | undefined
  children: React.ReactNode
}) {
  const source = useMemo(() => {
    const items = journalItems ?? []
    const recorded = items.some(
      ({ body, shortened }) =>
        !shortened &&
        body.kind === 'tool-call' &&
        body.name === 'spawn_agent' &&
        codexCollabRowAgentIds(body.input).includes(agentId) &&
        body.input !== null &&
        typeof body.input === 'object' &&
        'prompt' in body.input &&
        typeof body.input.prompt === 'string' &&
        body.input.prompt.trim().length > 0
    )
    const rosterItemId =
      roster?.get(agentId)?.rosterItemId ??
      items.find(
        ({ body }) =>
          body.kind === 'message' &&
          body.blocks.flatMap(namedSubagents).some((child) => child.id === agentId)
      )?.itemId
    return recorded ? null : rosterItemId
  }, [agentId, journalItems, roster])
  const key = JSON.stringify([target, sessionId, agentId, source])
  const owner = useRef(target)
  useLayoutEffect(() => {
    owner.current = target
  }, [target])
  const [recovered, setRecovered] = useState<{ key: string; prompt: string } | null>(null)
  useEffect(() => {
    if (!source || !owner.current || !sessionId) {
      return
    }
    let current = true
    void readStructuredSubagentAssignment(owner.current, {
      sessionId,
      agentId,
      rosterItemId: source
    })
      .then((prompt) => {
        if (current && prompt) {
          setRecovered({ key, prompt })
        }
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [agentId, key, sessionId, source])
  const value = useMemo(
    () => (recovered?.key === key ? { agentId, prompt: recovered.prompt } : null),
    [agentId, key, recovered]
  )
  return (
    <NativeChatRecoveredSubagentAssignment value={value}>
      {children}
    </NativeChatRecoveredSubagentAssignment>
  )
}
