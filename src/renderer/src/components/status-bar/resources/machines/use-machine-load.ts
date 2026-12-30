import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { isRuntimeScopeForbiddenError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { cpuPercentBetween, type HostLoad } from '#shared/diagnostics/host-load'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const POLL_MS = 5_000
// CPU needs two readings, so the second comes early, but after the host's 1 s reuse of the first.
const SECOND_READ_MS = 1_500
const TIMEOUT_MS = 5_000
// A teammate's machine always refuses; one held by an organization sign-in stops refusing after it.
const REFUSED_RETRY_MS = 60_000

export type MachineLoad =
  | { status: 'sampled'; cpuPercent: number | null; usedMemory: number; totalMemory: number }
  | { status: 'not-responding' }
  | { status: 'update-required' }

/** Polls one machine while `active`; the next read is scheduled only after the last one settles. */
export function useMachineLoad(environmentId: string | null, active: boolean): MachineLoad | null {
  const [load, setLoad] = useState<MachineLoad | null>(null)

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one timer, and `cancelled` stops a late answer restarting it.
  useEffect(() => {
    if (!active) {
      return
    }
    let cancelled = false
    let timer: number | undefined
    let previous: HostLoad | null = null
    let cpuPercent: number | null = null
    let misses = 0
    const read = async (): Promise<void> => {
      let nextInMs = POLL_MS
      try {
        const next = await callRuntimeRpc(
          environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
          'diagnostics.hostLoad',
          undefined,
          {
            timeoutMs: TIMEOUT_MS,
            // Only connected machines are asked, and an older one answers method_not_found.
            skipCompatibilityCheck: true,
            // A list left open is no use of an idle WSL host.
            background: true
          }
        )
        if (cancelled) {
          return
        }
        misses = 0
        if (previous) {
          cpuPercent = cpuPercentBetween(previous, next) ?? cpuPercent
        } else {
          nextInMs = SECOND_READ_MS
        }
        previous = next
        const { usedMemory, totalMemory } = next
        setLoad({ status: 'sampled', cpuPercent, usedMemory, totalMemory })
      } catch (error) {
        if (cancelled) {
          return
        }
        if (isMethodMissing(error, HOSTS_BEFORE.v1_4_328)) {
          // Not polled again until the list reopens or the machine reconnects.
          setLoad({ status: 'update-required' })
          return
        }
        if (isRuntimeScopeForbiddenError(error)) {
          previous = null
          cpuPercent = null
          setLoad(null)
          nextInMs = REFUSED_RETRY_MS
        } else {
          misses += 1
          // One slow answer keeps the shown reading.
          if (misses > 1 || previous === null) {
            previous = null
            cpuPercent = null
            setLoad({ status: 'not-responding' })
          }
        }
      }
      timer = window.setTimeout(() => void read(), nextInMs)
    }
    void read()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      setLoad(null)
    }
  }, [environmentId, active])

  return load
}
