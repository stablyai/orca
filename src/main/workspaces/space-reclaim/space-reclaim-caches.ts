import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  isNativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { spaceReclaimIdleDays } from '../../../shared/workspace-disk-space/space-reclaim-classify'
import { measureLocalFolderTree } from './space-reclaim-folder-size'
import type { SpaceReclaimPlan } from './space-reclaim-plan'

const BIG_FOLDER_BYTES = 1024 * 1024 * 1024
const UPDATER_CACHE_NAME = /^[\w.-]+$/

/** The per-user cache folder electron-updater keeps downloaded installers under. */
export function userCacheBase(): string {
  const home = homedir()
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  }
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Caches')
  }
  return process.env.XDG_CACHE_HOME || join(home, '.cache')
}

/** Desktop builds name their updater cache in app-update.yml; headless hosts have none. */
async function readUpdaterCacheDir(): Promise<string | null> {
  // Electron sets it; plain Node (orcad) leaves it undefined.
  const resources: string | undefined = process.resourcesPath
  if (typeof resources !== 'string' || resources.length === 0) {
    return null
  }
  const text = await readFile(join(resources, 'app-update.yml'), 'utf8').catch(() => null)
  const name = text ? /^updaterCacheDirName:\s*['"]?([^'"\s]+)/m.exec(text)?.[1] : undefined
  return name && UPDATER_CACHE_NAME.test(name) ? join(userCacheBase(), name) : null
}

async function updaterCachePlan(signal?: AbortSignal): Promise<SpaceReclaimPlan | null> {
  const dir = await readUpdaterCacheDir()
  if (!dir) {
    return null
  }
  const sizes = await measureLocalFolderTree(dir, signal)
  const children = sizes ? [...sizes.keys()].filter((path) => path !== dir) : []
  const sizeBytes = sizes?.get(dir) ?? null
  if (!sizeBytes || children.length === 0) {
    return null
  }
  return {
    candidate: {
      id: 'cache:updater',
      group: 'orca-cache',
      reason: 'update-cache',
      action: 'clear-cache',
      path: dir,
      displayName: 'Orca update downloads',
      sizeBytes,
      idleDays: null
    },
    removal: { kind: 'paths', paths: children, root: dir, idleDays: null }
  }
}

async function chatScratchPlan(
  idleDays: number,
  now: number,
  signal?: AbortSignal
): Promise<SpaceReclaimPlan | null> {
  const root = nativeChatScratchRootFor(getProfileUserDataPath())
  const names: string[] = await readdir(root).catch(() => [])
  const stale: string[] = []
  for (const name of names.filter(isNativeChatScratchFolderName)) {
    const info = await stat(join(root, name)).catch(() => null)
    if (info?.isDirectory() && spaceReclaimIdleDays(info.mtimeMs, now) >= idleDays) {
      stale.push(join(root, name))
    }
  }
  if (stale.length === 0) {
    return null
  }
  const sizes = await measureLocalFolderTree(root, signal)
  const sizeBytes = sizes ? stale.reduce((sum, path) => sum + (sizes.get(path) ?? 0), 0) : null
  return {
    candidate: {
      id: 'cache:chat-scratch',
      group: 'orca-cache',
      reason: 'chat-scratch',
      action: 'clear-cache',
      path: root,
      displayName: `Chat scratch folders (${stale.length})`,
      sizeBytes,
      idleDays
    },
    removal: { kind: 'paths', paths: stale, root, idleDays }
  }
}

/** Large folders in the user's cache, shown so people know where space went; never removed. */
async function bigCachePlans(
  skip: string | null,
  signal?: AbortSignal
): Promise<SpaceReclaimPlan[]> {
  const base = userCacheBase()
  const sizes = await measureLocalFolderTree(base, signal)
  if (!sizes) {
    return []
  }
  const plans: SpaceReclaimPlan[] = []
  for (const [path, sizeBytes] of sizes) {
    if (path === base || path === skip || sizeBytes < BIG_FOLDER_BYTES) {
      continue
    }
    plans.push({
      candidate: {
        id: `big:${path}`,
        group: 'big-folder',
        reason: 'big-cache',
        action: null,
        path,
        displayName: path,
        sizeBytes,
        idleDays: null
      },
      removal: { kind: 'none' }
    })
  }
  return plans
}

export async function collectSpaceReclaimCachePlans(
  idleDays: number,
  now: number,
  signal?: AbortSignal
): Promise<SpaceReclaimPlan[]> {
  const updater = await updaterCachePlan(signal)
  const scratch = await chatScratchPlan(idleDays, now, signal)
  const big = await bigCachePlans(updater?.candidate.path ?? null, signal)
  return [updater, scratch, ...big].filter((plan): plan is SpaceReclaimPlan => plan !== null)
}
