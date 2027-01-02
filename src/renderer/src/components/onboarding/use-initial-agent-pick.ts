import { useEffect, useRef } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { OnboardingAgentChoice } from './use-onboarding-agent-choice'

/** Selects the first detected agent once, unless one was chosen before or meanwhile. */
export function useInitialAgentPick({
  agentStepCompleted,
  settings,
  agent: { refreshDetectedAgents, selectFirstDetected }
}: {
  agentStepCompleted: boolean
  settings: GlobalSettings | null
  agent: OnboardingAgentChoice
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
      if (!confirmedBlank) {
        selectFirstDetected(ids)
      }
    })
  }, [confirmedBlank, refreshDetectedAgents, selectFirstDetected, waitingForAgentSettings])
}
