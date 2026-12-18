/** Names the DISPLAY value headless serve adopted for its own Xvfb, so terminals can drop it. */
export const ORCA_VIRTUAL_DISPLAY_ENV = 'ORCA_VIRTUAL_DISPLAY'

export function removeOrcaVirtualDisplayEnv(
  env: Record<string, string>,
  explicitEnv: Record<string, string> | undefined,
  inheritedMarker?: string
): void {
  // The spawn request may replace the marker before this runs, so serve's inherited marker
  // identifies which DISPLAY value Orca adopted; the in-env marker only covers direct calls.
  const virtualDisplay = inheritedMarker ?? env[ORCA_VIRTUAL_DISPLAY_ENV]
  delete env[ORCA_VIRTUAL_DISPLAY_ENV]
  if (!virtualDisplay || env.DISPLAY !== virtualDisplay || explicitEnv?.DISPLAY !== undefined) {
    return
  }
  // Why: nobody can see Orca's Xvfb, so GUI apps and X11 tools would target a hidden display
  // and even grab the user's desktop profile locks (#70197).
  delete env.DISPLAY
}
