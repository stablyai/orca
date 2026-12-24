import type { PtyProviderBufferSnapshotOptions } from '../../../providers/pty/provider-contract'
import { getProviderForPty } from '../provider/registry'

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

export async function noteViewerDepthFromRuntimeController(
  ptyId: string,
  rows: number
): Promise<void> {
  try {
    await getProviderForPty(ptyId).noteViewerDepth?.(ptyId, rows)
  } catch {
    // Best effort: the viewer's next deep reveal records it again.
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
