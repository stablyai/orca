// One shutdown for the parent's request and the parent-gone path; a second call must not return before the first flush ends.
export function shutdownOnce(run: () => Promise<void>): () => Promise<void> {
  let started: Promise<void> | null = null
  return () => (started ??= run())
}
