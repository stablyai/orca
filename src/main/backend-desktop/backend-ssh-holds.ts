// Opaque to the desktop. Like the desktop launch id, this lives only until app quit.
export let backendSshHolds: unknown

export function retainBackendSshHolds(value: unknown): void {
  backendSshHolds = value
}
