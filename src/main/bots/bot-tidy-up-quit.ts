// Quit stops tidy-ups from starting: a run waiting for a slot, or not yet at its agent, never starts
// one while the app tears its sessions down. Kept tiny so shutdown never loads the runner.
let quitting = false

export function stopTidyUpsForQuit(): void {
  quitting = true
}

export function tidyUpsStoppedForQuit(): boolean {
  return quitting
}
