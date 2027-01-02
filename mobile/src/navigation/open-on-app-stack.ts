import type { HostStackRouteTarget } from './host-stack-navigation'

/** The app navigates its own stack; only an app page has another to ask. */
export function openOnAppStack(
  _hostId: string,
  _target: HostStackRouteTarget,
  _inHostDocument: boolean
): boolean {
  return false
}
