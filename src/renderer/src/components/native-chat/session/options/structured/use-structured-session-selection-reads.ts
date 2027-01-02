import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { recomputeOn } from '@/lib/recompute-on'
import type { structuredSessionSelectionAuthority } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import type { StructuredSessionSelectionController } from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

// Matches structuredAgentSessionOptionStamp order; effective defaults may be omitted from status.
const STAMP_DEFAULTS = ['', '', '', '', '', 'false', 'false', 'default', 'default', '']
const sameStamp = (host: string, answered: string, last: string): boolean => {
  if (host === answered) {
    return true
  }
  const [h, a, l] = [host.split('|'), answered.split('|'), last.split('|')]
  const n = (v: string, i: number) => (v === STAMP_DEFAULTS[i] ? '' : v)
  return (
    h.length === STAMP_DEFAULTS.length &&
    a.length === STAMP_DEFAULTS.length &&
    h.every(
      // Steering and a context window may be reported without being saved.
      (v, i) =>
        n(v, i) === n(a[i]!, i) || ((i === 2 || i === 9) && !v) || (i === 4 && !a[i] && v === l[i])
    )
  )
}

/** Revalidate the queried base when local operations finish or host authority moves. */
export function useStructuredSessionSelectionReads(args: {
  controller: StructuredSessionSelectionController
  target: RuntimeClientTarget
  authority: ReturnType<typeof structuredSessionSelectionAuthority>
  hostOptionStamp: string
  answeredOptionStamp?: string
  turnId: string | null
  rereadOptions: () => void
}) {
  const { controller, target, authority, hostOptionStamp: stamp, turnId, rereadOptions } = args
  const answered = args.answeredOptionStamp ?? ''
  const [, setContact] = useState(0)
  const selectionRevision = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const terminal = recomputeOn([selectionRevision], () => controller.terminalSnapshot())
  const seen = useRef({ controller, authority, rereadOptions, stamp, last: stamp, turnId })
  useEffect(() => {
    const prev = seen.current
    if (
      prev.controller !== controller ||
      prev.authority !== authority ||
      prev.rereadOptions !== rereadOptions
    ) {
      seen.current = { controller, authority, rereadOptions, stamp, last: stamp, turnId }
      return
    }
    const stampChanged =
      stamp !== '' &&
      prev.stamp !== stamp &&
      !(prev.stamp === '' && sameStamp(stamp, answered, prev.last))
    const turnChanged = prev.turnId !== turnId
    prev.stamp = stamp
    prev.last = stamp || prev.last
    prev.turnId = turnId
    if (stampChanged || turnChanged) {
      rereadOptions()
    }
  }, [controller, authority, stamp, answered, turnId, rereadOptions])
  useEffect(() => {
    if (terminal) {
      rereadOptions()
    }
  }, [terminal, rereadOptions])
  useEffect(
    () =>
      target.kind === 'environment'
        ? subscribeRuntimeHostContactRegained(target.environmentId, () => {
            setContact((value) => value + 1)
            rereadOptions()
          })
        : undefined,
    [target, authority, controller, rereadOptions]
  )
  return selectionRevision
}
