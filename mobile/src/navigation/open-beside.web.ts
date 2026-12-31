import type { HostStackRouteTarget } from './host-stack-navigation'

type OpensBeside = (hostId: string, target: HostStackRouteTarget) => void

let opener: OpensBeside | null = null

/** Set while Home stands beside the screens it opens. */
export function setOpensBeside(next: OpensBeside | null): void {
  opener = next
}

/** Opens a computer's screen beside Home, in the place of the one there; false when the app should open it. */
export function openBeside(hostId: string, target: HostStackRouteTarget): boolean {
  opener?.(hostId, target)
  return opener !== null
}
