// Set synchronously once the host commits to shutting down (Electron will-quit, orcad shutdown admission).
let hostShuttingDown = false
// Reversible quit fence held during vetoable Electron before-quit until quit commits or aborts.
let hostQuitPending = false

export function markHostQuitPending(): void {
  hostQuitPending = true
}

export function clearHostQuitPending(): void {
  hostQuitPending = false
}

export function isHostQuitPending(): boolean {
  return hostQuitPending
}

export function markHostShuttingDown(): void {
  hostShuttingDown = true
}

export function isHostShuttingDown(): boolean {
  return hostShuttingDown
}

export function isHostStoppingOrShuttingDown(): boolean {
  return hostShuttingDown || hostQuitPending
}
