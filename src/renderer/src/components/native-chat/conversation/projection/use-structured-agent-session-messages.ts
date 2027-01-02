import { useMemo } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionOptimisticMessage } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { createDesktopStructuredAgentSessionMessageProjection } from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'

export function useStructuredAgentSessionMessages(
  items: readonly AgentJournalRenderItem[],
  optimistic: readonly StructuredAgentSessionOptimisticMessage[],
  submissions: readonly AgentJournalSubmission[]
) {
  const project = useMemo(() => createDesktopStructuredAgentSessionMessageProjection(), [])
  const messages = useMemo(
    () => project(items, optimistic, submissions),
    [items, optimistic, submissions, project]
  )
  return { messages, project }
}
