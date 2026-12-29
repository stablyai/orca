export type ScopedCodeViewerState<T> = { sourceKey: string; content: T }

export function updateScopedCodeViewerContent<T>(
  active: ScopedCodeViewerState<T> | null,
  sourceKey: string,
  content: T
): ScopedCodeViewerState<T> | null {
  return active?.sourceKey === sourceKey ? { sourceKey, content } : active
}
