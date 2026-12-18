import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { resolveRestoredPtyIncarnation, savedPtyBinding } from './restored-shutdown'
import { ptyIncarnationById, ptyOwnership } from './ownership-state'
import {
  tryGetProviderForPty,
  localProviderGeneration,
  resolvePtyExecutionHost,
  startupFallbackGeneration
} from './registry'

// Only a restored, unbound local ID can cross the fallback-to-daemon startup handoff.
export function capturePtyControlTarget(
  id: string,
  startup?: Promise<void>,
  store?: Store
): () => boolean {
  const incarnation = ptyIncarnationById.get(id)
  const host = resolvePtyExecutionHost(id)
  const owned = ptyOwnership.has(id)
  const generation = localProviderGeneration
  const saved = savedPtyBinding(id, store)
  return () => {
    const live = savedPtyBinding(id, store)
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

export async function dispatchRoutedPtyControl(
  id: string,
  store: Store | undefined,
  current: () => boolean,
  dispatch: (provider: IPtyProvider) => void | Promise<void>
): Promise<void> {
  const provider = tryGetProviderForPty(id)
  if (!provider || !current()) {
    return
  }
  let incarnation
  try {
    incarnation = await resolveRestoredPtyIncarnation(provider, id, store, undefined, true)
  } catch {
    return
  }
  if (current() && provider.matchesPtyRoute?.(id, incarnation) !== false) {
    await dispatch(provider)
  }
}
