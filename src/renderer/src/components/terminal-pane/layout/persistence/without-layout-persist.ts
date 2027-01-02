/** Runs `run` with PaneManager layout write-backs suppressed, then restores the previous setting. */
export function withoutLayoutPersist<T>(
  suppressLayoutPersistRef: { current: boolean },
  run: () => T
): T {
  const wasSuppressed = suppressLayoutPersistRef.current
  suppressLayoutPersistRef.current = true
  try {
    return run()
  } finally {
    suppressLayoutPersistRef.current = wasSuppressed
  }
}
