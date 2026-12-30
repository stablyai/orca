let revision = 0

/** Bumped by each profile change made in this process, so a check read before it knows it is stale. */
export function endpointProfilesRevision(): number {
  return revision
}

export function bumpEndpointProfilesRevision(): void {
  revision += 1
}
