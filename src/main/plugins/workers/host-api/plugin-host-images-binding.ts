import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { pluginRegisteredImageSrc } from '../../../../shared/plugins/images/plugin-registered-image'
import type { PluginImageRegistration } from '../../media/plugin-registered-images'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError } from './plugin-host-call-scope'

/** Main's registered images (plugin-registered-images.ts), as the host methods reach them. */
export type PluginImagesServices = {
  register(pluginId: string, data: ArrayBuffer | Uint8Array): PluginImageRegistration
}

export const PLUGIN_IMAGES_HANDLERS = {
  'images.register': bind(
    PLUGIN_HOST_API['images.register'],
    async ({ data }, { pluginId, services }) => {
      if (!services.images) {
        throw new PluginHostCallError('unavailable', 'components panels cannot show images here')
      }
      const registered = services.images.register(pluginId, data)
      if (!registered.ok) {
        throw registered.reason === 'too_large'
          ? new PluginHostCallError('too_large', 'the image exceeds 8 MiB')
          : new PluginHostCallError(
              'invalid_params',
              'data must be a static PNG, JPEG or WebP image of at most 4096 px a side'
            )
      }
      return { src: pluginRegisteredImageSrc(registered.sha256) }
    }
  )
} satisfies Record<string, BoundPluginHostMethod>
