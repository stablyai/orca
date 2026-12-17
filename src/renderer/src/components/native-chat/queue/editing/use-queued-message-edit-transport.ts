import { useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  useStructuredAgentSessionHostCapability,
  useStructuredAgentSessionHostEditsQueuedMessages,
  useStructuredAgentSessionHostEditsQueuedImages,
  useStructuredAgentSessionHostEditsQueuedSkills,
  useStructuredAgentSessionHostReordersQueuedMessages
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_SEND_CITATIONS_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { StructuredAgentSessionWrite } from '../../session/structured/writes/use-structured-agent-session-mutate'

export function useQueuedMessageEditTransport(
  target: RuntimeClientTarget,
  sessionId: string,
  write: StructuredAgentSessionWrite
) {
  const capable = useStructuredAgentSessionHostEditsQueuedMessages(target)
  const imagesCapable = useStructuredAgentSessionHostEditsQueuedImages(target)
  const skillsCapable = useStructuredAgentSessionHostEditsQueuedSkills(target)
  // A queued edit is strict too: an older host refuses the whole edit that carries `citations`.
  const citationsCapable = useStructuredAgentSessionHostCapability(
    target,
    AGENT_SESSION_SEND_CITATIONS_RUNTIME_CAPABILITY
  )
  const reorderCapable = useStructuredAgentSessionHostReordersQueuedMessages(target)
  return useMemo(
    () => ({
      target,
      sessionId,
      capable,
      imagesCapable,
      skillsCapable,
      citationsCapable,
      reorderCapable,
      write
    }),
    [
      target,
      sessionId,
      capable,
      imagesCapable,
      skillsCapable,
      citationsCapable,
      reorderCapable,
      write
    ]
  )
}
