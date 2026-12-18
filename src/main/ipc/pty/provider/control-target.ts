import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import { hasAttachedPtyIdentity, savedPtyBinding } from './restored-shutdown'
import { ptyIncarnationById, ptyOwnership } from './ownership-state'
import {
  localProviderGeneration,
  resolvePtyExecutionHost,
  startupFallbackGeneration,
  tryGetProviderForPty
} from './registry'

// Only a restored, unbound local ID can cross the fallback-to-daemon startup handoff.
export function capturePtyControlTarget(
  id: string,
  startup?: Promise<void>,
  store?: Store,
  route = tryGetProviderForPty(id)?.getPtyRoute?.(id)
): (settled?: boolean) => boolean {
  const incarnation = ptyIncarnationById.get(id)
  const host = resolvePtyExecutionHost(id)
  const owned = ptyOwnership.has(id)
  const generation = localProviderGeneration
  const bindingStore = hasAttachedPtyIdentity(id) ? undefined : store
  const saved = savedPtyBinding(id, bindingStore)
  return (settled = false) => {
    if (route) {
      const now = tryGetProviderForPty(id)?.getPtyRoute?.(id)
      // A successful shutdown can itself have removed the route.
      if (
        now
          ? now.provider !== route.provider || now.incarnationId !== route.incarnationId
          : !settled
      ) {
        return false
      }
    }
    const live = savedPtyBinding(id, bindingStore)
    return (
      saved !== null &&
      live !== null &&
      saved?.worktreeId === live?.worktreeId &&
      saved?.tabId === live?.tabId &&
      saved?.paneKey === live?.paneKey &&
      saved?.incarnationId === live?.incarnationId &&
      incarnation === ptyIncarnationById.get(id) &&
      host === resolvePtyExecutionHost(id) &&
      owned === ptyOwnership.has(id) &&
      (host !== LOCAL_EXECUTION_HOST_ID ||
        generation === localProviderGeneration ||
        (startup !== undefined && !owned && startupFallbackGeneration === generation))
    )
  }
}
