import type { MobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type {
  MobileWebBundleFetchResult,
  MobileWebBundleReusableAssets
} from '../../transport/web-bundle/mobile-web-bundle-fetch'
import { GenerationSeedCopyError } from './generation-seed'
import type { GenerationStore, StagedGeneration } from './generation-store-contract'

// A seed file that fails to copy turns the seed off, so one more round fetches what it would have supplied.
export async function fetchAndStageGeneration(args: {
  store: Pick<GenerationStore, 'openReusableAssets' | 'stageGeneration'>
  hostKey: string
  manifest: MobileWebBundleManifestRead | undefined
  fetch: (reusable?: MobileWebBundleReusableAssets) => Promise<MobileWebBundleFetchResult>
  signal?: AbortSignal
}): Promise<StagedGeneration> {
  const { store, hostKey } = args
  const round = async (): Promise<StagedGeneration> => {
    // Unavailable reuse is a cache miss, not a download failure.
    const reusable = await store.openReusableAssets(hostKey, args.manifest).catch(() => undefined)
    return store.stageGeneration(hostKey, await args.fetch(reusable), args.signal, reusable)
  }
  return round().catch((error: unknown) => {
    if (error instanceof GenerationSeedCopyError) {
      return round()
    }
    throw error
  })
}
