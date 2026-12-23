/** Dependency-free hooks so SSH, settings and transport paths can steer the desktop browser bridge. */
type DesktopBrowserBridgeControl = {
  reconcile(): void
  resetEnvironment(environmentId: string): void
  captureRetirement?(environmentId: string): (() => void) | undefined
  onSharedControlReady?(environmentId: string): void
  dispose?(): void
}

let control: DesktopBrowserBridgeControl | null = null

export function setDesktopBrowserBridgeControl(next: DesktopBrowserBridgeControl | null): void {
  control = next
}

export function requestDesktopBrowserBridgeReconcile(): void {
  try {
    control?.reconcile()
  } catch (error) {
    console.warn('[desktop-browser-bridge] reconcile failed:', error)
  }
}

/** A retired transport must not leave a bridge socket that still authenticates as the old peer. */
export function resetDesktopBrowserBridgeEnvironment(environmentId: string): void {
  try {
    control?.resetEnvironment(environmentId)
  } catch (error) {
    console.warn('[desktop-browser-bridge] reset failed:', error)
  }
}

export function captureDesktopBrowserBridgeRetirement(environmentId: string) {
  return control?.captureRetirement?.(environmentId)
}

/** Lets the bridge declare advisory unrouted status on an already-open control socket without dialing a new one. */
export function notifyDesktopBrowserBridgeSharedControlReady(environmentId: string): void {
  try {
    control?.onSharedControlReady?.(environmentId)
  } catch (error) {
    console.warn('[desktop-browser-bridge] shared-control sync failed:', error)
  }
}

export function disposeDesktopBrowserBridgeControl(): void {
  try {
    control?.dispose?.()
  } catch (error) {
    console.warn('[desktop-browser-bridge] dispose failed:', error)
  }
}

/** Hosts a person stopped for this app session; their persisted setting is untouched. */
const stoppedTargetIds = new Set<string>()

export function isDesktopBrowserBridgeHostStopped(targetId: string): boolean {
  return stoppedTargetIds.has(targetId)
}

/** Stopping detaches the host now; saving the host with the setting on lifts it before a restart. */
export function setDesktopBrowserBridgeHostStopped(targetId: string, stopped: boolean): void {
  const changed = stopped ? !stoppedTargetIds.has(targetId) : stoppedTargetIds.has(targetId)
  if (stopped) {
    stoppedTargetIds.add(targetId)
  } else {
    stoppedTargetIds.delete(targetId)
  }
  if (changed) {
    requestDesktopBrowserBridgeReconcile()
  }
}
