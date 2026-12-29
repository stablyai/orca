let systemSessionEnding = false

export function latchSystemSessionEnding(): void {
  systemSessionEnding = true
}

/** Windows said the session ends (shutdown, restart or sign-out). It never takes that back. */
export function isSystemSessionEnding(): boolean {
  return systemSessionEnding
}
