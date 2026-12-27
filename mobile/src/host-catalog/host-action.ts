type HostAction = 'disconnect' | 'connect' | 'replace' | 'forget' | 'select-usage'

// A second presentation process can follow explicit user decisions without observing socket churn.
type HostActionListener = (action: HostAction, hostId: string) => void
let listener: HostActionListener | undefined
type SignInListener = (publicKey: string | null) => void
let signInListener: SignInListener | undefined
let observer = false

// Set once in the separate display process, before loading its providers.
export function observeHostCatalog() {
  observer = true
  listener = undefined
  signInListener = undefined
}

export function isHostCatalogObserver() {
  return observer
}

export function publishesHostActions() {
  return listener !== undefined
}

export function setHostActionListener(next: HostActionListener, onSignIn: SignInListener) {
  listener = next
  signInListener = onSignIn
}

export function notifySignInChange(publicKey: string | null) {
  signInListener?.(publicKey)
}

export function notifyHostAction(action: HostAction, hostId: string) {
  listener?.(action, hostId)
}
