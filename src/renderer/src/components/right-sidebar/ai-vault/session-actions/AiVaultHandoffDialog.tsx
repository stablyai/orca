import { useMemo } from 'react'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { aiVaultHandoffDestinations, type AiVaultHandoff } from './ai-vault-handoff-destinations'
import { replaceAiVaultHandoff } from './ai-vault-handoff-store'
import { useAiVaultResumeTargetState } from './use-ai-vault-panel-session-resume'

export default function AiVaultHandoffDialog({
  handoff
}: {
  handoff: AiVaultHandoff
}): React.JSX.Element {
  const targets = useAiVaultResumeTargetState()
  const destinations = useMemo(
    () =>
      aiVaultHandoffDestinations(targets, handoff, (destination) =>
        replaceAiVaultHandoff(handoff, { ...handoff, destination })
      ),
    [targets, handoff]
  )
  return (
    <AgentSessionContinuationDialog
      open
      request={handoff.request}
      destinations={destinations}
      onOpenChange={(open) => {
        if (!open) {
          replaceAiVaultHandoff(handoff, null)
        }
      }}
    />
  )
}
