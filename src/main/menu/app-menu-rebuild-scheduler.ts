import { rebuildAppMenu } from './register-app-menu'

let rebuildScheduled = false

/** Coalesce bursty window registration and ownership claim events into one menu rebuild per turn. */
export function scheduleRebuildAppMenu(): void {
  if (rebuildScheduled) {
    return
  }
  rebuildScheduled = true
  const timer = setTimeout(() => {
    rebuildScheduled = false
    rebuildAppMenu()
  }, 0)
  timer.unref?.()
}
