import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../loading-store/store'
import {
  appUserDataPath,
  hiddenRetainedSourceTargetIds
} from '../source/catalog/orcad-source-visibility'

/** A hidden or frozen non-migrating source's session goes with its server: adopting it at startup resurrects closed/dirty tabs (#33539, #42761). */
export function visibleSessionHostIds(
  store: Pick<Store, 'getSshTargets'>,
  hostIds: readonly ExecutionHostId[],
  getUserDataPath = appUserDataPath
): ExecutionHostId[] {
  const hidden = new Set(
    hiddenRetainedSourceTargetIds(getUserDataPath, store.getSshTargets(), {
      hideJournalLessFenced: true
    })
  )
  return hostIds.filter((hostId) => {
    const parsed = parseExecutionHostId(hostId)
    return parsed?.kind !== 'ssh' || !hidden.has(parsed.targetId)
  })
}
