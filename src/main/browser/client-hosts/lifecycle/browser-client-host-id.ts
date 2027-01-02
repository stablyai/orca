import { randomUUID } from 'node:crypto'
import { readOrCreateBrowserHostClientId } from '../leases/browser-host-client-identity'

let browserHostClientId: string | null = null
let loading: Promise<string> | undefined

/** Resolve identity before window creation stamps it into renderer argv. */
export async function initializeBrowserClientHostId(profileDirectory: string): Promise<void> {
  if (browserHostClientId) {
    // A renderer may already hold this ID; replacing it would orphan its hosted pages.
    console.warn('[browser-client-host] hosting identity was read before startup resolved it')
    return
  }
  loading ??= readOrCreateBrowserHostClientId(profileDirectory)
  const id = await loading
  browserHostClientId ??= id
}

// The core reads the same desktop-only tab ownership without opening the identity file.
export function adoptDesktopBrowserClientHostId(id: string): void {
  browserHostClientId = id
}

/** Read the resolved host identity without minting a process-local fallback before startup. */
export function peekBrowserClientHostId(): string | null {
  return browserHostClientId
}

/** Isolated so windows can read host identity without loading the client-host runtime graph. */
export function getBrowserClientHostId(): string {
  // A process-local fallback permits hosting, but cannot preserve tabs across relaunch.
  browserHostClientId ??= randomUUID()
  return browserHostClientId
}
