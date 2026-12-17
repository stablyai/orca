import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { isRendererViewShowingPty, ptySizes } from '../delivery/visibility-state'
import { isHiddenRendererPty } from '../delivery/pty-hidden-delivery-gate'
import { hideRuntimeOwnedRendererDelivery } from './spawn-hidden-delivery'
import { activateSeededPtyRestore } from '../pane/terminal-spawn-restore'
import { seedAttachedRuntimeTerminal } from './seed-attached-runtime-terminal'
import { getProviderForPty, localProvider, resolvePtyExecutionHost } from '../provider/registry'
import type { PtyRuntimeControllerDeps } from './controller-deps'

export async function attachPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<boolean> {
  if (resolvePtyExecutionHost(ptyId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    return false
  }
  if (
    provider instanceof LocalPtyProvider ||
    (provider !== localProvider && !provider.activateRestored)
  ) {
    return false
  }
  // A pane's own hidden claim stays its own; a reveal or exit clears main's.
  if (!isRendererViewShowingPty(ptyId) && !isHiddenRendererPty(ptyId)) {
    hideRuntimeOwnedRendererDelivery(deps, ptyId)
  }
  let pending: Awaited<ReturnType<IPtyProvider['attach']>> = undefined
  try {
    const sequenceBeforeProviderAttach = deps.runtime?.getPtyOutputSequence?.(ptyId) ?? 0
    const sizeBeforeAttach = ptySizes.get(ptyId)
    const attachResult = await provider.attach(ptyId)
    pending = attachResult
    if (attachResult?.providerSequence) {
      deps.runtime?.synchronizePtyOutputSequenceFromProvider?.(
        ptyId,
        attachResult.providerSequence,
        sequenceBeforeProviderAttach
      )
    }
    if (attachResult) {
      seedAttachedRuntimeTerminal(deps.runtime, attachResult, sizeBeforeAttach)
      if (attachResult.isReattach && attachResult.snapshot !== undefined) {
        activateSeededPtyRestore(deps.runtime, provider, attachResult)
        pending = undefined
      }
    }
    deps.syncPtyBackgroundedDelivery?.(ptyId, 'main-attach')
    return true
  } catch {
    if (pending?.isReattach && pending.snapshot !== undefined && pending.incarnationId) {
      provider.discardRestored?.(pending.id, pending.incarnationId)
    }
    return false
  }
}
