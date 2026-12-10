import { useEffect, useMemo } from 'react'
import { PluginPanelImageUrlCache } from './plugin-panel-image-url-cache'

export type PluginDeclarativeImages = {
  loadImage: (path: string) => Promise<string | null>
  releaseImage: (path: string, pending: Promise<string | null>) => void
}

/**
 * Object URLs for a components panel's plugin images, read by main inside the plugin. One read per
 * path per session; every URL is revoked when the session changes or the panel closes.
 */
export function usePluginDeclarativeImages(sessionToken: string | null): PluginDeclarativeImages {
  const cache = useMemo(
    () =>
      new PluginPanelImageUrlCache(
        async (path) => {
          const read = window.api?.plugins?.panelImage
          const image = sessionToken && read ? await read({ sessionToken, path }) : null
          // Copied: a Blob needs bytes backed by a plain ArrayBuffer.
          return image
            ? URL.createObjectURL(
                new Blob([new Uint8Array(image.bytes)], { type: image.contentType })
              )
            : null
        },
        (url) => URL.revokeObjectURL(url)
      ),
    [sessionToken]
  )
  useEffect(() => () => cache.clear(), [cache])
  return useMemo(
    () => ({
      loadImage: (path) => cache.load(path),
      releaseImage: (path, pending) => cache.release(path, pending)
    }),
    [cache]
  )
}
