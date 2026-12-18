import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { resolveRestoredPtyIncarnation } from './restored-shutdown'
import { tryGetProviderForPty } from './registry'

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
  if (current() && provider.getPtyRoute?.(id)?.incarnationId === incarnation) {
    await dispatch(provider)
  }
}
