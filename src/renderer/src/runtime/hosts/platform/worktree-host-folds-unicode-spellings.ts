import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveWorktreeExecutionHostPlatform } from './execution-host-facts'

// macOS lists a decomposed (NFD) name for a file opened by its composed (NFC) spelling and treats
// both as one file; other hosts can hold both spellings as two different files.
export function worktreeHostFoldsUnicodeSpellings(
  worktreeId: string | null,
  root: string | null
): boolean {
  if (!worktreeId || worktreeId.startsWith('github-pr:')) {
    return false
  }
  const host = resolveWorktreeExecutionHostPlatform(
    useAppStore.getState(),
    readRuntimeStatuses(),
    worktreeId,
    root
  )
  return host.kind === 'known' && host.platform === 'darwin'
}

/** Asks the host at most once, and only when a caller finds an NFC/NFD twin. */
export function lazyWorktreeHostFoldsUnicodeSpellings(worktreeId: string | null): () => boolean {
  let folds: boolean | undefined
  return () => (folds ??= worktreeHostFoldsUnicodeSpellings(worktreeId, null))
}
