import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RunsOnChoice } from '../../../../../shared/automations/automation-runs-on'

type RunsOnChoicesReply = { fleetOn: boolean; choices: RunsOnChoice[] }

/** The fleet's "Runs on" choices, read once per editor while the worker fleet is on; null hides the field. */
export function useRunsOnChoices(): readonly RunsOnChoice[] | null {
  const fleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalWorkerFleet === true
  )
  const [choices, setChoices] = useState<readonly RunsOnChoice[] | null>(null)
  useEffect(() => {
    if (!fleetOn) {
      setChoices(null)
      return
    }
    let live = true
    callRuntimeRpc<RunsOnChoicesReply>(
      { kind: 'local' },
      'orchestration.runsOnChoices',
      {},
      { background: true }
    )
      .then((reply) => {
        if (live) {
          setChoices(reply.fleetOn ? reply.choices : null)
        }
      })
      .catch(() => {
        // An Orca without the method, or one that cannot answer now: the field stays hidden.
        if (live) {
          setChoices(null)
        }
      })
    return () => {
      live = false
    }
  }, [fleetOn])
  return choices
}
