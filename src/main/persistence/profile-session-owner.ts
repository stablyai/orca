import type { Store } from './loading-store/store'

export function assertWindowSessionOwner(
  store: Pick<Store, 'getProfileSessionOwner'>,
  owner: unknown
): void {
  const active = store.getProfileSessionOwner()
  // Legacy/offline stores have no profile identity; desktop stores must fail closed on missing tags.
  if (owner === undefined && active.profileId === undefined) {
    return
  }
  if (
    typeof owner !== 'object' ||
    owner === null ||
    !('profileId' in owner) ||
    owner.profileId !== active.profileId ||
    !('generation' in owner) ||
    owner.generation !== active.generation
  ) {
    throw new Error('stale_profile_session_write')
  }
}
