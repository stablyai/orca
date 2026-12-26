type HostAction = 'disconnect' | 'connect' | 'replace' | 'forget' | 'select-usage'

// A second presentation process can follow explicit user decisions without observing socket churn.
type HostActionListener = (action: HostAction, hostId: string) => void
let listener: HostActionListener | undefined

export function setHostActionListener(next: HostActionListener) {
  listener = next
}

export function notifyHostAction(action: HostAction, hostId: string) {
  listener?.(action, hostId)
}
