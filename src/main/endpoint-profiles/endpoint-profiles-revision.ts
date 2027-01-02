let revision = 0
const changes = new Set<() => void>()

/** Bumped by each profile change this process makes or sees, so a check read before it knows it is stale. */
export function endpointProfilesRevision(): number {
  return revision
}

export function bumpEndpointProfilesRevision(): void {
  revision += 1
  for (const changed of changes) {
    changed()
  }
}

/** Aborts on the first profile change after `since`, so every wait and write that honours a signal
 *  stops there. `dispose` stops listening. */
export function abortOnEndpointProfilesChange(since: number): {
  signal: AbortSignal
  dispose: () => void
} {
  const controller = new AbortController()
  const changed = (): void => {
    changes.delete(changed)
    controller.abort(new Error('Endpoint profiles changed'))
  }
  if (revision === since) {
    changes.add(changed)
  } else {
    changed()
  }
  return { signal: controller.signal, dispose: () => changes.delete(changed) }
}
