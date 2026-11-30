import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type {
  FolderUpgradeCandidate,
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'

type SendFn = (message: WorktreeCatalogWorkerResponse) => void

const UNTRUSTED_RETRY_MIN_MS = 2 * 60_000
const UNTRUSTED_RETRY_MAX_MS = 30 * 60_000

type FolderUpgradeState = {
  active: boolean
  candidates: FolderUpgradeCandidate[]
  pollIntervalMs: number
  idlePollIntervalMs: number
  visible: boolean
  parkedWhileHidden: boolean
  ticking: boolean
  timer: ReturnType<typeof setTimeout> | null
  rejectedMarkers: Map<string, string>
  untrustedMarkers: Map<string, { signature: string; retryAtMs: number; retryDelayMs: number }>
  inFlightMarkers: Map<string, string>
}

const folderUpgrade: FolderUpgradeState = {
  active: false,
  candidates: [],
  pollIntervalMs: 2_000,
  idlePollIntervalMs: 30_000,
  visible: true,
  parkedWhileHidden: false,
  ticking: false,
  timer: null,
  rejectedMarkers: new Map<string, string>(),
  untrustedMarkers: new Map<
    string,
    { signature: string; retryAtMs: number; retryDelayMs: number }
  >(),
  inFlightMarkers: new Map<string, string>()
}

async function readGitMarkerSignature(repoPath: string): Promise<string | null> {
  try {
    const marker = await stat(join(repoPath, '.git'))
    return `${marker.mtimeMs}:${marker.ctimeMs}:${marker.ino}`
  } catch {
    return null
  }
}

function scheduleFolderUpgradeTick(send: SendFn): void {
  if (!folderUpgrade.active) {
    return
  }
  if (folderUpgrade.timer) {
    clearTimeout(folderUpgrade.timer)
    folderUpgrade.timer = null
  }
  const delay =
    folderUpgrade.candidates.length > 0
      ? folderUpgrade.pollIntervalMs
      : folderUpgrade.idlePollIntervalMs
  folderUpgrade.timer = setTimeout(() => void runFolderUpgradeTick(send), delay)
  folderUpgrade.timer.unref?.()
}

async function runFolderUpgradeTick(send: SendFn): Promise<void> {
  folderUpgrade.timer = null
  if (!folderUpgrade.active || folderUpgrade.ticking) {
    return
  }
  if (!folderUpgrade.visible) {
    folderUpgrade.parkedWhileHidden = true
    return
  }
  folderUpgrade.ticking = true
  try {
    const liveKeys = new Set<string>()
    for (const candidate of folderUpgrade.candidates) {
      if (!folderUpgrade.active) {
        return
      }
      const key = normalizeRuntimePathForComparison(candidate.path)
      liveKeys.add(key)
      const signature = await readGitMarkerSignature(candidate.path)
      if (!folderUpgrade.active) {
        return
      }
      if (
        signature === null ||
        folderUpgrade.rejectedMarkers.get(key) === signature ||
        folderUpgrade.inFlightMarkers.get(key) === signature
      ) {
        continue
      }
      const untrusted = folderUpgrade.untrustedMarkers.get(key)
      const backingOff = untrusted?.signature === signature
      if (backingOff && performance.now() < untrusted.retryAtMs) {
        continue
      }
      folderUpgrade.inFlightMarkers.set(key, signature)
      send({
        type: 'folderUpgrade:markerDetected',
        repoId: candidate.repoId,
        path: candidate.path,
        signature
      })
    }
    for (const markers of [
      folderUpgrade.rejectedMarkers,
      folderUpgrade.untrustedMarkers,
      folderUpgrade.inFlightMarkers
    ]) {
      for (const key of markers.keys()) {
        if (!liveKeys.has(key)) {
          markers.delete(key)
        }
      }
    }
  } catch {
    // Transient fs error: retry on the next tick.
  } finally {
    folderUpgrade.ticking = false
  }
  if (folderUpgrade.active) {
    scheduleFolderUpgradeTick(send)
  }
}

export function handleWorktreeCatalogFolderUpgradeRequest(
  request: WorktreeCatalogWorkerRequest,
  send: SendFn
): boolean {
  if (request.type === 'folderUpgrade:sync') {
    const wasActive = folderUpgrade.active
    folderUpgrade.active = true
    folderUpgrade.candidates = request.candidates
    folderUpgrade.pollIntervalMs = request.pollIntervalMs
    folderUpgrade.idlePollIntervalMs = request.idlePollIntervalMs
    folderUpgrade.visible = request.visible
    if (request.becameVisible && folderUpgrade.parkedWhileHidden) {
      folderUpgrade.parkedWhileHidden = false
      void runFolderUpgradeTick(send)
      return true
    }
    if (!wasActive || request.wake) {
      scheduleFolderUpgradeTick(send)
    }
    return true
  }
  if (request.type === 'folderUpgrade:result') {
    const key = normalizeRuntimePathForComparison(request.path)
    if (folderUpgrade.inFlightMarkers.get(key) === request.signature) {
      folderUpgrade.inFlightMarkers.delete(key)
    }
    if (request.result === 'rejected') {
      folderUpgrade.rejectedMarkers.set(key, request.signature)
    }
    if (request.result === 'untrusted') {
      const untrusted = folderUpgrade.untrustedMarkers.get(key)
      const backingOff = untrusted?.signature === request.signature
      const retryDelayMs = backingOff
        ? Math.min(untrusted.retryDelayMs * 2, UNTRUSTED_RETRY_MAX_MS)
        : UNTRUSTED_RETRY_MIN_MS
      folderUpgrade.untrustedMarkers.set(key, {
        signature: request.signature,
        retryAtMs: performance.now() + retryDelayMs,
        retryDelayMs
      })
    } else {
      folderUpgrade.untrustedMarkers.delete(key)
    }
    return true
  }
  if (request.type === 'folderUpgrade:stop') {
    folderUpgrade.active = false
    folderUpgrade.candidates = []
    folderUpgrade.parkedWhileHidden = false
    folderUpgrade.rejectedMarkers.clear()
    folderUpgrade.untrustedMarkers.clear()
    folderUpgrade.inFlightMarkers.clear()
    if (folderUpgrade.timer) {
      clearTimeout(folderUpgrade.timer)
      folderUpgrade.timer = null
    }
    return true
  }
  return false
}
