import type { ChildProcess } from 'node:child_process'
import { signalProcessTree } from '@orca/process-host/process-tree-termination'
import { inFlightWindowsTreeKill } from '@orca/process-host/windows-tree-kill'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  type ClaimedCloneTarget,
  cleanupClaimedCloneTarget
} from '../../git/repositories/cloning/repo-clone-path'

export type ActiveCloneMetadata = {
  path: string
  pathKey: string
  claimedTarget: ClaimedCloneTarget
  process: ChildProcess
  abortRequested: boolean
  treeTerminationVerified: Promise<boolean> | null
  pendingAbortCleanup: Promise<void> | null
  resolvePendingAbortCleanup: (() => void) | null
}

// Keep the ID reserved during finalization even after cancellation is no longer possible.
const desktopClones = new Map<string, AbortController | ActiveCloneMetadata | null>()
const latestCloneByPath = new Map<string, ActiveCloneMetadata>()
const pendingAbortCleanupByPath = new Map<string, Promise<void>>()

export function registerPendingDesktopClone(key: string): AbortController {
  if (desktopClones.has(key)) {
    throw new Error('Clone request already in progress')
  }
  const controller = new AbortController()
  desktopClones.set(key, controller)
  return controller
}

export function clearDesktopCloneAbortTarget(key: string): void {
  desktopClones.set(key, null)
}

export function unregisterDesktopClone(key: string): void {
  desktopClones.delete(key)
}

export function waitPendingDesktopAbortCleanup(
  pathKey: string,
  signal?: AbortSignal
): Promise<void> {
  const pending = pendingAbortCleanupByPath.get(pathKey)
  return pending ? waitForPromiseWithSignal(pending, signal) : Promise.resolve()
}

export function registerActiveDesktopClone(
  key: string,
  path: string,
  pathKey: string,
  claimedTarget: ClaimedCloneTarget,
  process: ChildProcess
): ActiveCloneMetadata {
  const metadata: ActiveCloneMetadata = {
    path,
    pathKey,
    claimedTarget,
    process,
    abortRequested: false,
    treeTerminationVerified: null,
    pendingAbortCleanup: null,
    resolvePendingAbortCleanup: null
  }
  latestCloneByPath.set(pathKey, metadata)
  desktopClones.set(key, metadata)
  return metadata
}

export function clearDesktopClonePath(metadata: ActiveCloneMetadata): void {
  if (latestCloneByPath.get(metadata.pathKey) === metadata) {
    latestCloneByPath.delete(metadata.pathKey)
  }
}

async function stopActiveCloneProcess(child: ChildProcess): Promise<boolean> {
  if (process.platform !== 'win32') {
    child.kill()
    return true
  }
  if (await signalProcessTree(child).catch(() => false)) {
    return true
  }
  const inFlight = inFlightWindowsTreeKill(child)
  return inFlight ? (await inFlight) === 'exited' : false
}

export function abortDesktopClone(key: string): void {
  const clone = desktopClones.get(key)
  if (clone instanceof AbortController) {
    clone.abort(new Error('Clone aborted'))
    return
  }
  if (!clone || clone.abortRequested) {
    return
  }
  clone.abortRequested = true
  clone.pendingAbortCleanup = new Promise<void>((resolve) => {
    clone.resolvePendingAbortCleanup = resolve
  })
  pendingAbortCleanupByPath.set(clone.pathKey, clone.pendingAbortCleanup)
  clone.treeTerminationVerified = stopActiveCloneProcess(clone.process)
}

export async function cleanupOwnedDesktopCloneTarget(metadata: ActiveCloneMetadata): Promise<void> {
  // An aborted clone must not delete a newer retry targeting the same path.
  if (
    !metadata.claimedTarget.canCleanup ||
    !metadata.claimedTarget.ownedDirectoryIdentity ||
    latestCloneByPath.get(metadata.pathKey) !== metadata
  ) {
    return
  }
  await cleanupClaimedCloneTarget(metadata.path, metadata.claimedTarget)
}

export function settleDesktopCloneAbortCleanup(metadata: ActiveCloneMetadata): void {
  if (pendingAbortCleanupByPath.get(metadata.pathKey) === metadata.pendingAbortCleanup) {
    pendingAbortCleanupByPath.delete(metadata.pathKey)
  }
  metadata.resolvePendingAbortCleanup?.()
  metadata.pendingAbortCleanup = null
  metadata.resolvePendingAbortCleanup = null
}
