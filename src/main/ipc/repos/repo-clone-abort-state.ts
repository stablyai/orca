import type { ChildProcess } from 'node:child_process'
import {
  childProcessHasExited,
  signalProcessTree
} from '@orca/process-host/process-tree-termination'
import { inFlightWindowsTreeKill } from '@orca/process-host/windows-tree-kill'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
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
  generation: number
  pendingAbortCleanup: Promise<void> | null
  resolvePendingAbortCleanup: (() => void) | null
}

// Module scope preserves cancellation across macOS window recreation.
let activeClone: ActiveCloneMetadata | null = null
const unabortedClones = new Set<ActiveCloneMetadata>()
const pendingLocalCloneControllers = new Set<AbortController>()
let nextCloneGeneration = 1
const latestCloneGenerationByPath = new Map<string, number>()
const pendingAbortCleanupByPath = new Map<string, Promise<void>>()

export function addPendingDesktopCloneController(controller: AbortController): void {
  pendingLocalCloneControllers.add(controller)
}

export function deletePendingDesktopCloneController(controller: AbortController): void {
  pendingLocalCloneControllers.delete(controller)
}

export function waitPendingDesktopAbortCleanup(
  pathKey: string,
  signal?: AbortSignal
): Promise<void> {
  const pending = pendingAbortCleanupByPath.get(pathKey)
  return pending ? waitForPromiseWithSignal(pending, signal) : Promise.resolve()
}

export function registerActiveDesktopClone(
  path: string,
  pathKey: string,
  claimedTarget: ClaimedCloneTarget,
  process: ChildProcess
): ActiveCloneMetadata {
  const generation = nextCloneGeneration++
  latestCloneGenerationByPath.set(pathKey, generation)
  const metadata: ActiveCloneMetadata = {
    path,
    pathKey,
    claimedTarget,
    process,
    abortRequested: false,
    treeTerminationVerified: null,
    generation,
    pendingAbortCleanup: null,
    resolvePendingAbortCleanup: null
  }
  activeClone = metadata
  unabortedClones.add(metadata)
  return metadata
}

export function clearActiveDesktopClone(metadata: ActiveCloneMetadata): void {
  unabortedClones.delete(metadata)
  if (activeClone === metadata) {
    activeClone = null
  }
}

export function clearDesktopCloneGeneration(metadata: ActiveCloneMetadata): void {
  if (latestCloneGenerationByPath.get(metadata.pathKey) === metadata.generation) {
    latestCloneGenerationByPath.delete(metadata.pathKey)
  }
}

async function stopActiveCloneProcess(child: ChildProcess): Promise<boolean> {
  if (process.platform !== 'win32') {
    // Once Git has exited, its group id may belong to another process.
    if (!childProcessHasExited(child)) {
      void signalProcessTree(child)
    }
    return true
  }
  if (await signalProcessTree(child).catch(() => false)) {
    return true
  }
  const inFlight = inFlightWindowsTreeKill(child)
  return inFlight ? (await inFlight) === 'exited' : false
}

export function abortActiveDesktopClones(): void {
  for (const controller of pendingLocalCloneControllers) {
    controller.abort(new Error('Clone aborted'))
  }
  pendingLocalCloneControllers.clear()
  if (activeClone) {
    abortClone(activeClone)
  }
}

/** Cancel ends only the newest clone; no clone may outlive the app. */
export function abortDesktopClonesForShutdown(): void {
  abortActiveDesktopClones()
  for (const clone of unabortedClones) {
    abortClone(clone)
  }
}

function abortClone(clone: ActiveCloneMetadata): void {
  // A second signal would interrupt Git while it removes its partial folder.
  unabortedClones.delete(clone)
  if (activeClone === clone) {
    activeClone = null
  }
  clone.abortRequested = true
  if (!clone.resolvePendingAbortCleanup) {
    clone.pendingAbortCleanup = new Promise<void>((resolve) => {
      clone.resolvePendingAbortCleanup = resolve
    })
    pendingAbortCleanupByPath.set(clone.pathKey, clone.pendingAbortCleanup)
  }
  clone.treeTerminationVerified = stopActiveCloneProcess(clone.process)
}

export async function cleanupOwnedDesktopCloneTarget(metadata: ActiveCloneMetadata): Promise<void> {
  if (
    !metadata.claimedTarget.canCleanup ||
    !metadata.claimedTarget.ownedDirectoryIdentity ||
    latestCloneGenerationByPath.get(metadata.pathKey) !== metadata.generation
  ) {
    return
  }
  // An aborted clone must not delete a newer retry targeting the same path.
  if (
    activeClone &&
    activeClone.process !== metadata.process &&
    activeClone.pathKey === metadata.pathKey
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
