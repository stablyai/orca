import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { findStructuredAgentSessionReadOwner } from '../session/structured/read/structured-agent-session-read-owner-registry'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation
} from '../session/structured/writes/use-structured-agent-session-mutate'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** A card's Cancel. After the capability probe it reads the pressed chat's own reader on the pressed
 *  host synchronously (no effect-updated copy), in the pane visit the press came from. */
export function structuredPromptCancel(args: {
  admit: AdmitStructuredAgentSessionAction
  sessionId: string
  target: RuntimeClientTarget
  capturePresentation: CaptureStructuredAgentSessionPresentation
}) {
  const { admit, capturePresentation, sessionId, target } = args
  return (turnId: string | undefined, prompt?: { itemId: string; expectedRevision: number }) => {
    const presented = capturePresentation()
    const host = structuredAgentSessionHostKey(target)
    const pressedReader = findStructuredAgentSessionReadOwner(sessionId, target)
    return cancelStructuredAgentSessionPrompt(admit(), turnId, prompt, () => {
      const reader = findStructuredAgentSessionReadOwner(sessionId, target)
      return reader
        ? {
            ...reader.getSnapshot().state,
            host,
            presented: reader === pressedReader && presented()
          }
        : { ...EMPTY_STRUCTURED_AGENT_SESSION, host, presented: false }
    })
  }
}
