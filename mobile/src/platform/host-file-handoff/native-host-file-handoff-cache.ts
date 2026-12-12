import type { File as FsFile } from 'expo-file-system'
import type { MobileMediaStat } from '../../files/media/mobile-file-media-download'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

export type CachedHandoff = {
  clientId: number
  clientGeneration: number | undefined
  key: string
  stat: MobileMediaStat
  uri: string
  file: FsFile
}

// Weakly identify clients so retired connections and their row caches can be GC'd.
const clientTokens = new WeakMap<RpcClient, number>()
let nextClientToken = 0

export function clientToken(client: RpcClient): number {
  const existing = clientTokens.get(client)
  if (existing !== undefined) {
    return existing
  }
  nextClientToken += 1
  clientTokens.set(client, nextClientToken)
  return nextClientToken
}

// Bounded to one latest staged file per verb folder (orca-pdf, orca-document, orca-file-share).
const lastCachedByFolder = new Map<string, CachedHandoff>()

function matchesCachedHandoff(
  entry: CachedHandoff | undefined,
  clientId: number,
  clientGeneration: number | undefined,
  key: string,
  stat: MobileMediaStat
): entry is CachedHandoff {
  // Require ctime so hosts omitting change time (e.g. older SSH stat) never serve same-size stale bytes.
  return (
    entry !== undefined &&
    stat.ctime !== undefined &&
    entry.clientId === clientId &&
    entry.clientGeneration === clientGeneration &&
    entry.key === key &&
    entry.stat.size === stat.size &&
    entry.stat.mtime === stat.mtime &&
    entry.stat.ctime === stat.ctime &&
    entry.file.exists
  )
}

export function findReusableCacheEntry(
  folder: string,
  clientId: number,
  clientGeneration: number | undefined,
  key: string,
  stat: MobileMediaStat
): { entry: CachedHandoff; sameFolder: boolean } | null {
  const own = lastCachedByFolder.get(folder)
  if (matchesCachedHandoff(own, clientId, clientGeneration, key, stat)) {
    return { entry: own, sameFolder: true }
  }
  for (const [candidateFolder, candidate] of lastCachedByFolder) {
    if (
      candidateFolder !== folder &&
      matchesCachedHandoff(candidate, clientId, clientGeneration, key, stat)
    ) {
      return { entry: candidate, sameFolder: false }
    }
  }
  return null
}

export function setCachedHandoff(folder: string, entry: CachedHandoff): void {
  lastCachedByFolder.set(folder, entry)
}

export function clearCachedHandoff(folder: string): void {
  lastCachedByFolder.delete(folder)
}
