import { useEffect, useRef } from 'react'
import { cancelStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation
} from '../session/structured/writes/use-structured-agent-session-mutate'
import type { StructuredAgentSessionState } from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** A card's Cancel: what it reads after the capability probe is the chat shown now, on its host,
 *  in the pane visit the press came from. */
export function useStructuredPromptCancel(args: {
  admit: AdmitStructuredAgentSessionAction
  stateRef: { readonly current: StructuredAgentSessionState }
  target: RuntimeClientTarget
  capturePresentation: CaptureStructuredAgentSessionPresentation
}) {
  const { admit, capturePresentation, stateRef, target } = args
  const hostRef = useRef(structuredAgentSessionHostKey(target))
  useEffect(() => {
    hostRef.current = structuredAgentSessionHostKey(target)
  }, [target])
  return (turnId: string | undefined, prompt?: { itemId: string; expectedRevision: number }) => {
    const presented = capturePresentation()
    return cancelStructuredAgentSessionPrompt(admit(), turnId, prompt, () => ({
      ...stateRef.current,
      host: hostRef.current,
      presented: presented()
    }))
  }
}
