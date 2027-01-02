import * as z from 'zod'
import { errorMessage } from '#shared/errors/error-message'
import type { MobileWebBundleAssetRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import { joinUri } from './generation-cache-uri'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import type { GenerationFileSystem } from './generation-store-file-system'

const SEED_INDEX_NAME = 'seed.json'

const seedIndexSchema = z.object({
  assets: z.array(z.object({ sha256: z.string(), byteLength: z.number() }))
})

// Fonts and images shipped in the app, one file per hash. It only supplies bytes: the computer's
// manifest names every asset, and nothing is used until it hashes to that manifest's entry.
export type GenerationSeed = {
  has(asset: MobileWebBundleAssetRead): boolean
  // Still true once a failed copy has turned the seed off: a download may have planned on it before.
  lists(asset: MobileWebBundleAssetRead): boolean
  check(asset: MobileWebBundleAssetRead): Promise<boolean>
  copyTo(asset: MobileWebBundleAssetRead, target: string): Promise<void>
}

export class GenerationSeedCopyError extends Error {}

// Null when the app carries no readable seed; every asset is then fetched.
async function openGenerationSeed(
  fs: GenerationFileSystem,
  seedUri: string
): Promise<GenerationSeed | null> {
  const text = await fs.readText(joinUri(seedUri, SEED_INDEX_NAME)).catch(() => null)
  const index = seedIndexSchema.safeParse(text === null ? null : parseJsonOrNull(text))
  if (!index.success) {
    return null
  }
  const lengths = new Map(index.data.assets.map((asset) => [asset.sha256, asset.byteLength]))
  let off = false
  const lists = (asset: MobileWebBundleAssetRead): boolean =>
    lengths.get(asset.sha256) === asset.byteLength
  const has = (asset: MobileWebBundleAssetRead): boolean => !off && lists(asset)
  const hashesTo = async (uri: string, asset: MobileWebBundleAssetRead): Promise<boolean> =>
    (await fs.sha256(uri)) === asset.sha256
  return {
    has,
    lists,
    // Hashed here, during the download, so a damaged seed file is fetched rather than failing the stage.
    check: async (asset) =>
      has(asset) && (await hashesTo(joinUri(seedUri, asset.sha256), asset).catch(() => false)),
    copyTo: async (asset, target) => {
      try {
        if (off) {
          throw new Error(`the seed no longer supplies ${asset.path}`)
        }
        await fs.copyFile(joinUri(seedUri, asset.sha256), target)
        if (!(await hashesTo(target, asset))) {
          throw new Error(`the seed copy of ${asset.path} does not match the manifest`)
        }
      } catch (error) {
        // Its check passed, so the other files may fail alike; until relaunch, every one is fetched.
        off = true
        throw new GenerationSeedCopyError(errorMessage(error), { cause: error })
      }
    }
  }
}

// Read by the first download, never at launch.
export function lazyGenerationSeed(
  fs: GenerationFileSystem,
  seedUri: string | undefined
): () => Promise<GenerationSeed | null> {
  let opened: Promise<GenerationSeed | null> | undefined
  return () =>
    (opened ??= seedUri === undefined ? Promise.resolve(null) : openGenerationSeed(fs, seedUri))
}
