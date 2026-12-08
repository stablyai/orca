import { homedir } from 'node:os'
import { dirname, parse } from 'node:path'
import { stat } from 'node:fs/promises'
import type { SpaceReclaimScanResult } from '../../../shared/workspace-disk-space/space-reclaim-types'
import { normalizeSpaceReclaimIdleDays } from '../../../shared/workspace-disk-space/space-reclaim-classify'
import { readVolumeSpaceMib } from '../../runtime/hosts/host-resources'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { collectSpaceReclaimCachePlans } from './space-reclaim-caches'
import { rememberSpaceReclaimPlans, type SpaceReclaimPlan } from './space-reclaim-plan'
import {
  findStrayWorkspaceFolders,
  planStrayFolder,
  spaceReclaimPathKey
} from './space-reclaim-strays'
import { scanSpaceReclaimWorktrees, type SpaceReclaimStore } from './space-reclaim-worktrees'

const MIB = 1024 * 1024

/** Roots never walked for strays: home, its parents and the volume root hold people's own folders. */
function isUnsafeStrayRoot(root: string): boolean {
  const key = spaceReclaimPathKey(root)
  if (key === spaceReclaimPathKey(parse(key).root)) {
    return true
  }
  for (let at = homedir(); ; at = dirname(at)) {
    if (spaceReclaimPathKey(at) === key) {
      return true
    }
    if (dirname(at) === at) {
      return false
    }
  }
}

async function workspaceRoots(store: SpaceReclaimStore): Promise<string[]> {
  const settings = store.getSettings()
  const candidates = [
    settings.workspaceDir,
    ...(settings.workspaceDirHistory ?? []).map((layout) => layout.path)
  ].filter((path): path is string => typeof path === 'string' && path.length > 0)
  const unique = [...new Map(candidates.map((path) => [spaceReclaimPathKey(path), path])).values()]
  const roots: string[] = []
  for (const root of unique) {
    const info = await stat(root).catch(() => null)
    if (info?.isDirectory() && !isUnsafeStrayRoot(root)) {
      roots.push(root)
    }
  }
  return roots
}

/** What fills this host's disk and what may safely go; candidates are remembered for apply. */
export async function scanSpaceReclaim(
  store: SpaceReclaimStore,
  options: { idleDays?: number; signal?: AbortSignal; now?: number } = {}
): Promise<SpaceReclaimScanResult> {
  const now = options.now ?? Date.now()
  const idleDays = normalizeSpaceReclaimIdleDays(options.idleDays)
  const { signal } = options
  const settings = store.getSettings()
  const volume = await readVolumeSpaceMib(settings.workspaceDir || homedir())
  const worktrees = await scanSpaceReclaimWorktrees(store, idleDays, now, signal)
  const strayPaths = await findStrayWorkspaceFolders(
    await workspaceRoots(store),
    worktrees.knownPaths
  )
  const strays = await mapWithConcurrency(strayPaths, 3, (stray) =>
    planStrayFolder(stray, idleDays, now, signal)
  )
  const caches = await collectSpaceReclaimCachePlans(idleDays, now, signal)
  const plans = [
    ...worktrees.plans,
    ...strays.filter((plan): plan is SpaceReclaimPlan => plan !== null),
    ...caches
  ]
  const scanId = rememberSpaceReclaimPlans(plans, now)
  return {
    scanId,
    scannedAt: now,
    idleDays,
    disk: volume
      ? {
          path: settings.workspaceDir || homedir(),
          freeBytes: volume.freeMib * MIB,
          totalBytes: volume.totalMib * MIB
        }
      : null,
    candidates: plans
      .map((plan) => plan.candidate)
      .sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0))
  }
}
