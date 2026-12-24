import { getIntlLocale } from '../../../i18n/i18n'
import {
  FRAME_EVENTS,
  type PluginFrameLocale
} from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent } from '../../../../../shared/plugins/frames/plugin-protocol'
import type { PluginFrameWindow } from './plugin-frame-host-lanes'

/** Current UI locale in the same BCP-47 form the hello message carries. */
export function currentPluginFrameLocale(): string {
  return getIntlLocale()
}

/** Updates a loaded frame's locale in place; remounting would discard the plugin's state. */
export function postPluginFrameLocale(
  frameWindow: PluginFrameWindow | null | undefined,
  locale: string = currentPluginFrameLocale()
): void {
  const payload: PluginFrameLocale = { locale }
  frameWindow?.postMessage(pluginEvent(FRAME_EVENTS.locale, payload), '*')
}
