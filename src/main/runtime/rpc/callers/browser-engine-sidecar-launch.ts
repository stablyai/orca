// An orcad's browser engine is an Orca app it starts without pairing; orcad is the caller on its socket.
let sidecarAppName: string | undefined

export function markBrowserEngineSidecarLaunch(appName: string): void {
  sidecarAppName = appName
}

export function getBrowserEngineSidecarAppName(): string | undefined {
  return sidecarAppName
}

/** True in an orcad's browser engine, whose runtime calls come from that orcad, not from agents. */
export function isBrowserEngineSidecarLaunch(): boolean {
  return sidecarAppName !== undefined
}
