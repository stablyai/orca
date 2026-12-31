import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { recomputeOn } from '@/lib/recompute-on'
import type { structuredSessionSelectionAuthority } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import type { StructuredSessionSelectionController } from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** Revalidate the queried base when local operations finish or host authority moves. */
export function useStructuredSessionSelectionReads(args: {
  controller: StructuredSessionSelectionController
  target: RuntimeClientTarget
  authority: ReturnType<typeof structuredSessionSelectionAuthority>
  hostOptionStamp: string
  turnId: string | null
  rereadOptions: () => void
}) {
  const { controller, target, authority, hostOptionStamp, turnId, rereadOptions } = args
  const [, setContact] = useState(0)
  const selectionRevision = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const terminal = recomputeOn([selectionRevision], () => controller.terminalSnapshot())
  const seenStamp = useRef(hostOptionStamp)
  const seenTurnId = useRef(turnId)
  useEffect(() => {
    const stampChanged = seenStamp.current !== hostOptionStamp
    const turnChanged = seenTurnId.current !== turnId
    seenStamp.current = hostOptionStamp
    seenTurnId.current = turnId
    if ((stampChanged && hostOptionStamp !== '') || turnChanged) {
      rereadOptions()
    }
  }, [hostOptionStamp, turnId, rereadOptions])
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
