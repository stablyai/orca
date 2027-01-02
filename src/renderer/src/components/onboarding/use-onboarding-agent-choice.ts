import { useCallback, useMemo, useRef, useState } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { buildAgentPickedPayload } from './agent-picked-payload'
import { useArrivingSettings } from './onboarding-settings-hydration'
import { useOnboardingAgentSurface } from './use-onboarding-agent-surface'
import { useOnboardingYoloPermissions } from './use-onboarding-yolo-permissions'

function savedAgent(settings: GlobalSettings | null): TuiAgent | null {
  const agent = settings?.defaultTuiAgent
  return agent && agent !== 'blank' ? agent : null
}

export type OnboardingAgentChoice = ReturnType<typeof useOnboardingAgentChoice>

/** Which agent to use, whether it opens as Chat or Terminal, and what it may do. Nothing is saved here. */
export function useOnboardingAgentChoice(
  settings: GlobalSettings | null,
  agentStepCompleted: boolean
) {
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')
  const isDetectingAgents = useAppStoreFields(
    ['isDetectingAgents', 'isRefreshingAgents'],
    (s) => s.isDetectingAgents || s.isRefreshingAgents
  )
  const pathSource = useAppStoreKey('pathSource')
  const pathFailureReason = useAppStoreKey('pathFailureReason')

  const [selectedAgent, setSelectedAgent] = useState<TuiAgent | null>(() => savedAgent(settings))
  const { yoloPermissions, yoloPermissionsChosen, setYoloPermissionsInteractive } =
    useOnboardingYoloPermissions(settings)
  const interactedRef = useRef(false)
  const arrivingAgent = savedAgent(useArrivingSettings(settings))
  if (arrivingAgent !== null && !interactedRef.current && selectedAgent !== arrivingAgent) {
    setSelectedAgent(arrivingAgent)
  }

  const selectedAgentRef = useRef(selectedAgent)
  // The stable pick handler needs current detection evidence at click time.
  const detection = { detectedAgentIds, isDetectingAgents, pathSource, pathFailureReason }
  const detectionRef = useRef(detection)
  // Written while rendering: from an effect, a click or detection answer before it would read the previous choice.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  selectedAgentRef.current = selectedAgent
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  detectionRef.current = detection
  const pickAgent = useCallback((value: TuiAgent | null, fromCollapsedSection = false) => {
    interactedRef.current = true
    const prev = selectedAgentRef.current
    setSelectedAgent(value)
    if (value === null || value === prev) {
      return
    }
    const atClick = detectionRef.current
    // Track picks at click time so telemetry captures changes before step completion.
    track(
      'onboarding_agent_picked',
      buildAgentPickedPayload({
        agent: value,
        detectedAgentIds: atClick.detectedAgentIds ?? [],
        isDetecting: atClick.isDetectingAgents,
        fromCollapsedSection,
        pathSource: atClick.pathSource,
        pathFailureReason: atClick.pathFailureReason
      })
    )
  }, [])
  const selectFirstDetected = useCallback((ids: readonly TuiAgent[]) => {
    if (selectedAgentRef.current === null) {
      setSelectedAgent(getAgentCatalog().find((agent) => ids.includes(agent.id))?.id ?? null)
    }
  }, [])

  const { agentSurface, setAgentSurface, chatAgents, chatDetected, refreshDetectedAgents } =
    useOnboardingAgentSurface({
      settings,
      // Step 1 saves the surface, so only a flow that finished it has a choice to reflect.
      surfaceChosen: agentStepCompleted,
      selectedAgent,
      agentInteractedRef: interactedRef,
      setSelectedAgent
    })
  const detectedSet = useMemo(() => new Set(detectedAgentIds ?? []), [detectedAgentIds])

  return {
    selectedAgent,
    pickAgent,
    selectFirstDetected,
    /** Once true, detection no longer replaces the agent. */
    interactedRef,
    agentSurface,
    setAgentSurface,
    chatAgents,
    chatDetected,
    detectedSet,
    isDetectingAgents,
    refreshDetectedAgents,
    yoloPermissions,
    yoloPermissionsChosen,
    setYoloPermissions: setYoloPermissionsInteractive
  }
}
