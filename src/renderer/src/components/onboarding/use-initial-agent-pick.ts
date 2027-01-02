import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { useChatAgentDetection } from './use-onboarding-agent-surface'

/** Selects the first detected agent once, unless one was chosen before or meanwhile. */
export function useInitialAgentPick({
  agentStepCompleted,
  settings,
  refreshDetectedAgents,
  selectedAgentRef,
  setSelectedAgent
}: {
  agentStepCompleted: boolean
  settings: GlobalSettings | null
  refreshDetectedAgents: ReturnType<typeof useChatAgentDetection>['refreshDetectedAgents']
  selectedAgentRef: { readonly current: TuiAgent | null }
  setSelectedAgent: Dispatch<SetStateAction<TuiAgent | null>>
}): void {
  // On resume, wait for settings because both a confirmed blank and an unchosen agent appear as null.
  const waitingForAgentSettings = agentStepCompleted && settings === null
  const confirmedBlank = agentStepCompleted && settings?.defaultTuiAgent === 'blank'
  const didAutoSelectRef = useRef(false)
  useEffect(() => {
    if (didAutoSelectRef.current || waitingForAgentSettings) {
      return
    }
    didAutoSelectRef.current = true
    // Refresh PATH on mount; pre-hydration session-cache entries can falsely report no agents.
    // First-run setup is a user act: it may start the default WSL distro to find its agents.
    void refreshDetectedAgents(undefined, { wakeWslDistro: true }).then((ids) => {
      if (confirmedBlank || selectedAgentRef.current !== null) {
        return
      }
      const preferred = getAgentCatalog().find((agent) => ids.includes(agent.id))?.id ?? null
      setSelectedAgent(preferred)
    })
  }, [
    confirmedBlank,
    refreshDetectedAgents,
    selectedAgentRef,
    setSelectedAgent,
    waitingForAgentSettings
  ])
}
