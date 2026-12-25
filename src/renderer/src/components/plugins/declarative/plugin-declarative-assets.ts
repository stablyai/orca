import { createContext } from 'react'
import type { PluginLinkClick } from '../../../../../shared/plugins/view/plugin-view-protocol'

/**
 * What a drawn panel needs from its host beyond events: plugin image files (as object URLs the
 * host made from bytes main read inside the plugin) and the checked link-open path.
 */
export type PluginDeclarativeHostServices = {
  /** Resolves an object URL for a plugin-relative image, or null when it cannot be shown. */
  loadImage?: (path: string) => Promise<string | null>
  /** Ends one `loadImage` (pass what it returned), so the host may drop a URL nothing shows. */
  releaseImage?: (path: string, pending: Promise<string | null>) => void
  /** Opens an `http(s):`/`mailto:` URL once the control carrying `gestureId` has settled. */
  openLink?: (href: string, gestureId: string, click: PluginLinkClick) => void
  /** Changes with each tree the plugin sends. An `orca-image:` image Orca had dropped asks again
   *  then, so it shows once the worker registered it again. */
  treeKey?: unknown
}

export const PluginDeclarativeHostServicesContext = createContext<PluginDeclarativeHostServices>({})

/** Links Orca opens outside itself; anything else in Markdown stays text. */
export function isPluginDeclarativeExternalHref(href: string | undefined): href is string {
  return typeof href === 'string' && /^(https?:\/\/|mailto:)/i.test(href) && href.length <= 2048
}
