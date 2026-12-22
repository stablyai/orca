import { useCallback, useEffect, useRef, useState } from 'react'
import type { QuiboMachineHealth } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getQuiboClaudeLimitsRpc,
  getQuiboMachineHealthRpc,
  listQuiboAutomationsRpc
} from './quibo-runtime-client'
import type { QuiboAutomationSummary, QuiboClaudeLimits } from './quibo-shell-types'

const EMPTY_CLAUDE_LIMITS: QuiboClaudeLimits = {
  fiveHourPercent: null,
  fiveHourReset: null,
  weeklyPercent: null,
  weeklyReset: null
}

type MachineDetails = {
  target: RuntimeClientTarget | null
  health: QuiboMachineHealth | null
  healthChecked: boolean
  automations: QuiboAutomationSummary[]
  claudeLimits: QuiboClaudeLimits
}

const NO_DETAILS: MachineDetails = {
  target: null,
  health: null,
  healthChecked: false,
  automations: [],
  claudeLimits: EMPTY_CLAUDE_LIMITS
}

/** Machine-level data that can be slow, so each part fills in as its own RPC resolves. */
export function useQuiboMachineDetails(target: RuntimeClientTarget) {
  // Why: keyed by target, so no switch of computer can leave the previous one's data on screen.
  const [stored, setStored] = useState<MachineDetails>(NO_DETAILS)
  const details = stored.target === target ? stored : NO_DETAILS
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])

  const apply = useCallback(
    (patch: Partial<MachineDetails>) => {
      // Why: a slow reply from the previous computer must not land on the one selected now.
      if (targetRef.current === target) {
        setStored((prev) => ({ ...(prev.target === target ? prev : NO_DETAILS), ...patch, target }))
      }
    },
    [target]
  )

  const markHealthChecked = useCallback(() => apply({ healthChecked: true }), [apply])

  const refreshMachineDetails = useCallback(() => {
    void getQuiboMachineHealthRpc(target)
      .then((health) => apply({ health }))
      .catch(() => {})
      .then(markHealthChecked)
    void listQuiboAutomationsRpc(target)
      .catch(() => [])
      .then((automations) => apply({ automations }))
    void getQuiboClaudeLimitsRpc(target)
      .catch(() => EMPTY_CLAUDE_LIMITS)
      .then((claudeLimits) => apply({ claudeLimits }))
  }, [target, apply, markHealthChecked])

  const resetMachineDetails = useCallback(() => setStored(NO_DETAILS), [])

  return {
    health: details.health,
    healthChecking: details.health === null && !details.healthChecked,
    automations: details.automations,
    claudeLimits: details.claudeLimits,
    refreshMachineDetails,
    markHealthChecked,
    resetMachineDetails
  }
}
