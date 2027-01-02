/** Dependency-free hooks so SSH, settings and transport paths can steer the desktop browser bridge. */
type DesktopBrowserBridgeControl = {
  reconcile(): void
  resetEnvironment(environmentId: string): void
  onSharedControlReady?(environmentId: string): void
  onAllowed?(targetId: string): void
  onStopped?(targetId: string): void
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

/** Hosts a person stopped for this app session and the revision at which each host was last stopped. */
let stoppedTargetRevisions = new Map<string, number>()
let revision = 0

export function desktopBrowserBridgeStops(): {
  stopped: [string, number][]
  revision: number
} {
  return { stopped: [...stoppedTargetRevisions.entries()], revision }
}

export function desktopBrowserBridgeStopRevision(targetId: string): number | undefined {
  return stoppedTargetRevisions.get(targetId)
}

export function copyDesktopBrowserBridgeStops(snapshot: {
  stopped: [string, number][]
  revision: number
}): void {
  if (snapshot.revision < revision) {
    return
  }
  stoppedTargetRevisions = new Map(snapshot.stopped)
  revision = snapshot.revision
}

export function allowDesktopBrowserBridgeHost(targetId: string, expectedRevision: number): void {
  if (stoppedTargetRevisions.get(targetId) === expectedRevision) {
    setDesktopBrowserBridgeHostStopped(targetId, false)
  }
}

export function isDesktopBrowserBridgeHostStopped(targetId: string): boolean {
  return stoppedTargetRevisions.has(targetId)
}

/** Stopping detaches the host now; saving the host with the setting on lifts it before a restart. */
export function setDesktopBrowserBridgeHostStopped(targetId: string, stopped: boolean): void {
  if (!stopped && control?.onAllowed) {
    control.onAllowed(targetId)
    return
  }
  if (stopped) {
    const changed = !stoppedTargetRevisions.has(targetId)
    revision += 1
    stoppedTargetRevisions.set(targetId, revision)
    if (control?.onStopped) {
      control.onStopped(targetId)
      return
    }
    if (changed) {
      requestDesktopBrowserBridgeReconcile()
    }
    return
  }
  if (stoppedTargetRevisions.delete(targetId)) {
    revision += 1
    requestDesktopBrowserBridgeReconcile()
  }
}
