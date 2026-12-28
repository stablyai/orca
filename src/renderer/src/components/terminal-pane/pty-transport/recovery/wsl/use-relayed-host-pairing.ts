import type { WslHostConnectionState } from '../../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { parseRelayedWslHostEnvironmentId } from '../../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  isRuntimeHostPairingRefused,
  type RuntimeEnvironmentStatus
} from '../../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

function selectPairing(
  entry: RuntimeEnvironmentStatus | undefined
): 'accepted' | 'refused' | undefined {
  if (isRuntimeHostPairingRefused(entry)) {
    return 'refused'
  }
  return entry?.snapshot?.verification === 'verified' && !entry.snapshot.retired
    ? 'accepted'
    : undefined
}

/** A WSL host on another computer has no state here, so its panes return when that computer accepts this one again. */
export function useRelayedHostPairing(ownerEnvironmentId: string | null): {
  state: WslHostConnectionState | undefined
  refused: boolean
} {
  const relayed = ownerEnvironmentId ? parseRelayedWslHostEnvironmentId(ownerEnvironmentId) : null
  const pairing = useRuntimeHostStatusViewSelector(relayed?.pairedEnvironmentId, selectPairing)
  return {
    state: pairing === 'accepted' ? 'ready' : undefined,
    refused: pairing === 'refused'
  }
}
