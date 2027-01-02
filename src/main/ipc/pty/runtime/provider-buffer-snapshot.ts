import type { PtyProviderBufferSnapshotOptions } from '../../../providers/pty/provider-contract'
import { getProviderForPty } from '../../../providers/pty/registry'

export async function serializeProviderBufferFromRuntimeController(
  ptyId: string,
  opts?: PtyProviderBufferSnapshotOptions
) {
  try {
    // Unmounted restored daemon PTYs still need provider snapshots for phone navigation.
    return (await getProviderForPty(ptyId).getBufferSnapshot?.(ptyId, opts)) ?? null
  } catch {
    return null
  }
}

export async function readProviderImagesFromRuntimeController(ptyId: string, paintedSeq?: number) {
  try {
    return (await getProviderForPty(ptyId).getImages?.(ptyId, paintedSeq)) ?? []
  } catch {
    return []
  }
}

export function supportsVisibleProjectionSnapshotFromRuntimeController(ptyId: string): boolean {
  try {
    return getProviderForPty(ptyId).supportsVisibleProjectionSnapshot?.(ptyId) === true
  } catch {
    return false
  }
}

export function canProvideAuthoritativeBufferSnapshotFromRuntimeController(ptyId: string): boolean {
  try {
    return getProviderForPty(ptyId).canProvideAuthoritativeBufferSnapshot?.(ptyId) === true
  } catch {
    return false
  }
}
