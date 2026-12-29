import { useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  useStructuredAgentSessionHostChecksQueuedSendText,
  useStructuredAgentSessionHostEditsQueuedMessages,
  useStructuredAgentSessionHostEditsQueuedImages,
  useStructuredAgentSessionHostEditsQueuedSkills,
  useStructuredAgentSessionHostReordersQueuedMessages
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { StructuredAgentSessionWrite } from '../../session/structured/writes/use-structured-agent-session-mutate'

export function useQueuedMessageEditTransport(
  target: RuntimeClientTarget,
  sessionId: string,
  write: StructuredAgentSessionWrite
) {
  const capable = useStructuredAgentSessionHostEditsQueuedMessages(target)
  const imagesCapable = useStructuredAgentSessionHostEditsQueuedImages(target)
  const skillsCapable = useStructuredAgentSessionHostEditsQueuedSkills(target)
  const reorderCapable = useStructuredAgentSessionHostReordersQueuedMessages(target)
  const sendFingerprintCapable = useStructuredAgentSessionHostChecksQueuedSendText(target)
  return useMemo(
    () => ({
      target,
      sessionId,
      capable,
      imagesCapable,
      skillsCapable,
      reorderCapable,
      sendFingerprintCapable,
      write
    }),
    [
      target,
      sessionId,
      capable,
      imagesCapable,
      skillsCapable,
      reorderCapable,
      sendFingerprintCapable,
      write
    ]
  )
}
