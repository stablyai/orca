import {
  BRIDGE_RECENT_PHOTOS_VERB,
  recentPhotosParamsSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-recent-photos-verb'
import type { BridgeNativeVerb } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { createNativeMediaVerbServer, type NativeMediaDeps } from './native-media'
import {
  renderRecentPhotos,
  type RecentPhotoDevice,
  type RecentPhotosPresenter
} from './native-recent-photos'

type MediaVerbServer = (verb: BridgeNativeVerb, params: unknown) => Promise<unknown>

/** The media server plus the recent photos sheet: tapped photos stage and mint like a library pick. */
export function createRecentPhotosMediaServer(
  deps: NativeMediaDeps & { readonly recentPhotos?: RecentPhotoDevice },
  presentRecentPhotos: RecentPhotosPresenter | undefined
): MediaVerbServer {
  let tapped: readonly string[] | null = null
  const { recentPhotos } = deps
  const serveMedia = createNativeMediaVerbServer({
    ...deps,
    launchLibrary: async (options) => {
      const ids = tapped
      tapped = null
      if (ids === null || !recentPhotos) {
        return deps.launchLibrary(options)
      }
      return { canceled: false, assets: await renderRecentPhotos(recentPhotos, ids) }
    }
  })
  async function serveRecentPhotos(params: unknown): Promise<unknown> {
    recentPhotosParamsSchema.parse(params)
    if (!presentRecentPhotos || !recentPhotos) {
      throw new Error('this shell cannot show recent photos')
    }
    // Capture the page generation before the sheet opens, so photos chosen for a replaced page are never minted.
    const generation = deps.registry.generation
    const ids = await presentRecentPhotos()
    if (ids.length === 0 || deps.registry.generation !== generation) {
      return { items: [] }
    }
    tapped = ids
    try {
      return await serveMedia('native.media.pick', { source: 'library', multiple: true })
    } finally {
      tapped = null
    }
  }
  return (verb, params) =>
    verb === BRIDGE_RECENT_PHOTOS_VERB ? serveRecentPhotos(params) : serveMedia(verb, params)
}
