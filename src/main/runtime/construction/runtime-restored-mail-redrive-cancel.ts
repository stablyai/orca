type RestoredMailRedriveOwner = { cancelRestoredMailRedrive(handle: string): void }

function hasRestoredMailRedrive(owner: unknown): owner is RestoredMailRedriveOwner {
  return (
    typeof owner === 'object' &&
    owner !== null &&
    'cancelRestoredMailRedrive' in owner &&
    typeof owner.cancelRestoredMailRedrive === 'function'
  )
}

export function cancelRuntimeRestoredMailRedrive(owner: unknown, handle: string): void {
  if (!hasRestoredMailRedrive(owner)) {
    throw new Error('Runtime has no restored-mail redrive.')
  }
  owner.cancelRestoredMailRedrive(handle)
}
