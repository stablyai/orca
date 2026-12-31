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
  answeredOptionStamp?: string
  turnId: string | null
  rereadOptions: () => void
}) {
  const { controller, target, authority, hostOptionStamp, turnId, rereadOptions } = args
  const answeredStamp = args.answeredOptionStamp ?? ''
  const [, setContact] = useState(0)
  const selectionRevision = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const terminal = recomputeOn([selectionRevision], () => controller.terminalSnapshot())
  const seen = useRef({ controller, authority, rereadOptions, stamp: hostOptionStamp, turnId })
  useEffect(() => {
    const prev = seen.current
    if (
      prev.controller !== controller ||
      prev.authority !== authority ||
      prev.rereadOptions !== rereadOptions
    ) {
      seen.current = { controller, authority, rereadOptions, stamp: hostOptionStamp, turnId }
      return
    }
    const stampChanged =
      hostOptionStamp !== '' &&
      prev.stamp !== hostOptionStamp &&
      !(prev.stamp === '' && hostOptionStamp === answeredStamp)
    const turnChanged = prev.turnId !== turnId
    if (hostOptionStamp !== '') {
      prev.stamp = hostOptionStamp
    }
    prev.turnId = turnId
    if (stampChanged || turnChanged) {
      rereadOptions()
    }
  }, [controller, authority, hostOptionStamp, answeredStamp, turnId, rereadOptions])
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
