// Read-only bridge so desktop renderer modules can inspect the active web environment ID
// without statically importing web-runtime-session (E2EE crypto and WebSocket transport).
type ActiveWebEnvironmentReaders = {
  getActiveEnvironmentId: () => string | null
  getLoadedActiveEnvironmentId: () => string | null
}

let readers: ActiveWebEnvironmentReaders | null = null

export function registerActiveWebEnvironmentReaders(next: ActiveWebEnvironmentReaders): void {
  readers = next
}

export function getActiveWebEnvironmentId(): string | null {
  return readers ? readers.getActiveEnvironmentId() : null
}

export function getLoadedActiveWebEnvironmentId(): string | null {
  return readers ? readers.getLoadedActiveEnvironmentId() : null
}
