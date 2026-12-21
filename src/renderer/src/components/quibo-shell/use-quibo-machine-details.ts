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

/** Machine-level data that can be slow, so each part fills in as its own RPC resolves. */
export function useQuiboMachineDetails(target: RuntimeClientTarget) {
  const [health, setHealth] = useState<QuiboMachineHealth | null>(null)
  const [automations, setAutomations] = useState<QuiboAutomationSummary[]>([])
  const [claudeLimits, setClaudeLimits] = useState<QuiboClaudeLimits>(EMPTY_CLAUDE_LIMITS)
  const targetRef = useRef(target)
  useEffect(() => {
    targetRef.current = target
  }, [target])

  const refreshMachineDetails = useCallback(
    (healthTarget: RuntimeClientTarget) => {
      // Why: a slow reply from the previous computer must not land on the one selected now.
      const ifCurrent =
        <T>(apply: (value: T) => void) =>
        (value: T) => {
          if (targetRef.current === target) {
            apply(value)
          }
        }
      void getQuiboMachineHealthRpc(healthTarget)
        .then(ifCurrent(setHealth))
        .catch(() => {})
      void listQuiboAutomationsRpc(target)
        .catch(() => [])
        .then(ifCurrent(setAutomations))
      void getQuiboClaudeLimitsRpc(target)
        .catch(() => EMPTY_CLAUDE_LIMITS)
        .then(ifCurrent(setClaudeLimits))
    },
    [target]
  )

  const resetMachineDetails = useCallback(() => {
    setHealth(null)
    setAutomations([])
    setClaudeLimits(EMPTY_CLAUDE_LIMITS)
  }, [])

  return { health, automations, claudeLimits, refreshMachineDetails, resetMachineDetails }
}
