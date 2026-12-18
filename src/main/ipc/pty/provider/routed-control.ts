import type { ApplyTerminalMirror } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider, PtyControlTarget } from '../../../providers/pty/provider-contract'
import { resolveRestoredPtyIncarnation } from './restored-shutdown'
import { tryGetProviderForPty } from './registry'

export async function dispatchRoutedPtyControl(
  id: string,
  store: Store | undefined,
  current: () => boolean,
  dispatch: (provider: IPtyProvider, target: PtyControlTarget) => Promise<void>,
  apply?: ApplyTerminalMirror
): Promise<boolean> {
  const provider = tryGetProviderForPty(id)
  if (!provider || !current()) {
    return false
  }
  let incarnation
  try {
    incarnation = await resolveRestoredPtyIncarnation(provider, id, store, undefined, true)
  } catch {
    return false
  }
  const route = provider.getPtyRoute?.(id)
  if (!current() || !route || route.incarnationId !== incarnation) {
    return false
  }
  const valid = () => {
    const live = provider.getPtyRoute?.(id)
    return current() && live?.provider === route.provider && live.incarnationId === incarnation
  }
  try {
    await dispatch(provider, { expectedIncarnationId: incarnation })
  } catch {
    return false
  }
  return valid() && (!apply || (await apply(valid)))
}
