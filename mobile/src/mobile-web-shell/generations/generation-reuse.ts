import type { MobileWebBundleReusableAssets } from '../../transport/web-bundle/mobile-web-bundle-fetch'
import {
  mobileWebBundleAssets,
  type MobileWebBundleAssetRead
} from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import { requireStorablePath } from './generation-asset-path'
import { joinUri } from './generation-cache-uri'
import { listGenerationHostDirectories } from './generation-host-directories'
import type { GenerationSeed } from './generation-seed'
import type { ActiveGeneration } from './generation-store'
import type { GenerationFileSystem } from './generation-store-file-system'

type ReusableGenerationAssets = MobileWebBundleReusableAssets & {
  copyTo(asset: MobileWebBundleAssetRead, target: string): Promise<void>
}

// This host's build first, then every other cached host's, then the app's seed.
export async function reusableAssetsOfHosts(
  fs: GenerationFileSystem,
  hostKey: string,
  readGeneration: (hostKey: string) => Promise<ActiveGeneration | null>,
  kept?: ActiveGeneration,
  seed?: GenerationSeed | null
): Promise<ReusableGenerationAssets> {
  const others = (await listGenerationHostDirectories(fs))
    .map((host) => host.name)
    .filter((key) => key !== hostKey)
  const generations: ActiveGeneration[] = kept === undefined ? [] : [kept]
  for (const host of [hostKey, ...others]) {
    const active = await readGeneration(host).catch(() => null)
    if (active !== null) {
      generations.push(active)
    }
  }
  return reusableAssetsOf(fs, generations, seed)
}

// Copy immutable, previously hash-verified assets without reading them into JS; match content so renamed assets remain reusable.
export function reusableAssetsOf(
  fs: GenerationFileSystem,
  generations: readonly ActiveGeneration[],
  seed?: GenerationSeed | null
): ReusableGenerationAssets {
  const byHash = new Map<string, { directory: string; asset: MobileWebBundleAssetRead }[]>()
  for (const generation of generations) {
    // Aliased paths can have overwritten verified bytes under a different manifest hash.
    const assets = mobileWebBundleAssets(generation.manifest)
    const paths = assets.map((asset) => asset.path.toLowerCase())
    if (new Set(paths).size !== paths.length) {
      continue
    }
    const seen = new Set<string>()
    for (const asset of assets) {
      const { sha256 } = asset
      if (seen.has(sha256)) {
        continue
      }
      seen.add(sha256)
      const sources = byHash.get(sha256) ?? []
      sources.push({ directory: generation.directory, asset })
      byHash.set(sha256, sources)
    }
  }
  const cachedFilesOf = (asset: MobileWebBundleAssetRead): string[] => {
    const sources: string[] = []
    for (const cached of byHash.get(asset.sha256) ?? []) {
      if (cached.asset.byteLength === asset.byteLength) {
        try {
          sources.push(joinUri(cached.directory, requireStorablePath(cached.asset.path)))
        } catch {
          // An unstorable cached path cannot supply a reusable file.
        }
      }
    }
    return sources
  }
  return {
    has: (asset) => cachedFilesOf(asset).length > 0 || seed?.has(asset) === true,
    check: async (asset) => {
      for (const source of cachedFilesOf(asset)) {
        if ((await fs.fileSize(source).catch(() => null)) === asset.byteLength) {
          return true
        }
      }
      return (await seed?.check(asset)) === true
    },
    // Copy from this offer's snapshot while the store queue protects its surviving sources.
    copyTo: async (asset, target) => {
      let failure = new Error(
        `the cached generation no longer holds the reused asset ${asset.path}`
      )
      const copies = cachedFilesOf(asset).map((source) => async () => {
        await fs.copyFile(source, target)
        if ((await fs.fileSize(target)) !== asset.byteLength) {
          throw new Error(`the reused asset ${asset.path} did not copy whole`)
        }
      })
      if (seed?.lists(asset) === true) {
        copies.push(() => seed.copyTo(asset, target))
      }
      for (const copy of copies) {
        try {
          await copy()
          return
        } catch (error) {
          await fs.delete(target)
          if (error instanceof Error) {
            failure = error
          }
        }
      }
      throw failure
    }
  }
}
