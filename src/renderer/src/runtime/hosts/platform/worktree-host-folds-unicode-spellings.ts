import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveWorktreeExecutionHostPlatform } from './execution-host-facts'

function worktreeHostPlatform(
  worktreeId: string | null,
  root: string | null
): NodeJS.Platform | null {
  if (!worktreeId || worktreeId.startsWith('github-pr:')) {
    return null
  }
  const host = resolveWorktreeExecutionHostPlatform(
    useAppStore.getState(),
    readRuntimeStatuses(),
    worktreeId,
    root
  )
  return host.kind === 'known' ? host.platform : null
}

// macOS lists a decomposed (NFD) name for a file opened by its composed (NFC) spelling and treats
// both as one file; other hosts can hold both spellings as two different files.
export function worktreeHostFoldsUnicodeSpellings(
  worktreeId: string | null,
  root: string | null
): boolean {
  return worktreeHostPlatform(worktreeId, root) === 'darwin'
}

/** macOS and Windows open `Readme.md` and `README.md` as one file; Linux can hold both. */
export function worktreeHostIgnoresLetterCase(
  worktreeId: string | null,
  root: string | null
): boolean {
  const platform = worktreeHostPlatform(worktreeId, root)
  return platform === 'darwin' || platform === 'win32'
}

/** Asks the host at most once, and only when a caller finds an NFC/NFD twin. */
export function lazyWorktreeHostFoldsUnicodeSpellings(worktreeId: string | null): () => boolean {
  let folds: boolean | undefined
  return () => (folds ??= worktreeHostFoldsUnicodeSpellings(worktreeId, null))
}

/** Asks the host at most once, and only when a caller finds the same path in another letter case. */
export function lazyWorktreeHostIgnoresLetterCase(
  worktreeId: string | null,
  root: string | null
): () => boolean {
  let ignores: boolean | undefined
  return () => (ignores ??= worktreeHostIgnoresLetterCase(worktreeId, root))
}
