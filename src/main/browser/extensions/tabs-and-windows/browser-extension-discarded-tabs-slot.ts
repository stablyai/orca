let onWindowSessionSaveUnchanged: ((hostId: string | null | undefined) => void) | null = null

export function registerWindowSessionSaveUnchangedHook(
  hook: (hostId: string | null | undefined) => void
): void {
  onWindowSessionSaveUnchanged = hook
}

export function noteWindowSessionSaveUnchanged(hostId: string | null | undefined): void {
  onWindowSessionSaveUnchanged?.(hostId)
}
