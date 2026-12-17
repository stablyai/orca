import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { ptyIncarnationById, ptyOwnership } from './ownership-state'
import { localProviderGeneration, resolvePtyExecutionHost } from './registry'

// Only a restored, unbound local ID can cross the fallback-to-daemon startup handoff.
export function capturePtyControlTarget(id: string, starting = false): () => boolean {
  const incarnation = ptyIncarnationById.get(id)
  const host = resolvePtyExecutionHost(id)
  const owned = ptyOwnership.has(id)
  const generation = localProviderGeneration
  return () =>
    incarnation === ptyIncarnationById.get(id) &&
    host === resolvePtyExecutionHost(id) &&
    (!owned || ptyOwnership.has(id)) &&
    (host !== LOCAL_EXECUTION_HOST_ID ||
      generation === localProviderGeneration ||
      (starting && !owned && localProviderGeneration === generation + 1))
}
