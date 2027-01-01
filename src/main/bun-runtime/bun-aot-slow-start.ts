import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BunAotStagedHelper } from '#shared/runtime/bun-aot-rollout-policy'

type SlowStartHelper = 'scanner' | BunAotStagedHelper

let heldOnNode = false

/** A slow scanner start says the computer was busy, so only the scanner leaves Bun, until the app restarts. */
export function isScannerHeldOnNode(): boolean {
  return heldOnNode
}

export function setScannerHeldOnNode(held: boolean): void {
  heldOnNode = held
}

// Beside the failure markers, which survive pruning of old runtimes.
function unprovenStartPath(
  userDataPath: string,
  appVersion: string,
  helper: SlowStartHelper
): string {
  return join(userDataPath, 'runtime', 'bun-aot-failures', `${appVersion}.${helper}-unproven`)
}

/** Whether Bun's last start of this helper was given up without an answer. */
export function hasUnprovenStart(
  userDataPath: string,
  appVersion: string,
  helper: SlowStartHelper
): Promise<boolean> {
  return access(unprovenStartPath(userDataPath, appVersion, helper)).then(
    () => true,
    () => false
  )
}

export async function recordUnprovenStart(
  userDataPath: string,
  appVersion: string,
  helper: SlowStartHelper
): Promise<void> {
  const path = unprovenStartPath(userDataPath, appVersion, helper)
  await mkdir(dirname(path), { recursive: true }).catch(() => {})
  await writeFile(path, '1\n').catch(() => {})
}

export async function clearUnprovenStart(
  userDataPath: string,
  appVersion: string,
  helper: SlowStartHelper
): Promise<void> {
  await rm(unprovenStartPath(userDataPath, appVersion, helper), { force: true }).catch(() => {})
}
