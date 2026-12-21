import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorPhysicalFileKey } from '../../model-lifetime/identity/editor-physical-file-key'

// Keyed by `editorPhysicalFileKey`: one physical file. Each entry is the tail of that file's writers.
const tails = new Map<string, Promise<void>>()

export function hasPendingEditorFileWrite(
  state: WorktreeOperationRouteState,
  file: OpenFile
): boolean {
  if (tails.size === 0) {
    return false
  }
  const key = editorPhysicalFileKey(state, file, file.filePath)
  return key !== null && tails.has(key)
}

/** Runs `write` after every earlier write to the same physical file; a null key (unknown host) runs at once. */
export function withEditorFileWriteLock<T>(
  key: string | null,
  write: () => Promise<T>
): Promise<T> {
  if (key === null) {
    return write()
  }
  const result = (tails.get(key) ?? Promise.resolve()).then(write)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  tails.set(key, tail)
  void tail.then(() => {
    if (tails.get(key) === tail) {
      tails.delete(key)
    }
  })
  return result
}
