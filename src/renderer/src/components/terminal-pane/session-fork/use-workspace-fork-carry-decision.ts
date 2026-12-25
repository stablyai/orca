import { useEffect, useRef, useState } from 'react'
import type { WorkspaceForkCarryDecision } from './workspace-agent-fork'
import type { WorkspaceForkCarryFailure } from './workspace-fork-git'

/** Holds a fork at a failed copy until the user decides; closing the dialog decides `stop`. */
export function useWorkspaceForkCarryDecision(): {
  carryFailure: WorkspaceForkCarryFailure | null
  ask: (failure: WorkspaceForkCarryFailure) => Promise<WorkspaceForkCarryDecision>
  decide: (decision: WorkspaceForkCarryDecision) => void
} {
  const [carryFailure, setCarryFailure] = useState<WorkspaceForkCarryFailure | null>(null)
  const pending = useRef<((decision: WorkspaceForkCarryDecision) => void) | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // Another modal can replace this one; an undecided fork would block its source forever.
      pending.current?.('stop')
    }
  }, [])

  return {
    carryFailure,
    ask: (failure) =>
      new Promise((resolve) => {
        if (!mounted.current) {
          resolve('stop')
          return
        }
        pending.current = resolve
        setCarryFailure(failure)
      }),
    decide: (decision) => {
      setCarryFailure(null)
      pending.current?.(decision)
      pending.current = null
    }
  }
}
