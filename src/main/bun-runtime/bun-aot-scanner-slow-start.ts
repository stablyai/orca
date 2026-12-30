import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

let heldOnNode = false

/** A slow scanner start says the computer was busy, so only the scanner leaves Bun, until the app restarts. */
export function isScannerHeldOnNode(): boolean {
  return heldOnNode
}

export function setScannerHeldOnNode(held: boolean): void {
  heldOnNode = held
}

// Beside the failure markers, which survive pruning of old runtimes.
function unprovenStartPath(userDataPath: string, appVersion: string): string {
  return join(userDataPath, 'runtime', 'bun-aot-failures', `${appVersion}.scanner-unproven`)
}

/** Whether an earlier session gave up on Bun's scanner without ever seeing it start. */
export function hasUnprovenScannerStart(
  userDataPath: string,
  appVersion: string
): Promise<boolean> {
  return access(unprovenStartPath(userDataPath, appVersion)).then(
    () => true,
    () => false
  )
}

export async function recordUnprovenScannerStart(
  userDataPath: string,
  appVersion: string
): Promise<void> {
  const path = unprovenStartPath(userDataPath, appVersion)
  await mkdir(dirname(path), { recursive: true }).catch(() => {})
  await writeFile(path, '1\n').catch(() => {})
}

export async function clearUnprovenScannerStart(
  userDataPath: string,
  appVersion: string
): Promise<void> {
  await rm(unprovenStartPath(userDataPath, appVersion), { force: true }).catch(() => {})
}
