let reopened = false

export function markLaunchReopened(yes: boolean): void {
  reopened = yes
}

/** Whether this launch put a screen over Home, which then need not be drawn before the splash goes. */
export function launchPlaceReopened(): boolean {
  return reopened
}
