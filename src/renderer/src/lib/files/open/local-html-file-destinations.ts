import {
  httpLinkActionDestinationsFor,
  type HttpLinkActionDestinations,
  type HttpLinkDestination
} from '@/lib/browser/navigation/http-link-destinations'
import { useAppStore } from '@/store/index'
import type { ExplicitFileOpenDestination } from './terminal-file-open-failure'

export function isHtmlFilePath(filePath: string): boolean {
  return /\.html?$/i.test(filePath)
}

/** A local HTML file is a page, so it opens where http links do. */
export function localHtmlFileDestinations(): HttpLinkActionDestinations {
  return httpLinkActionDestinationsFor(useAppStore.getState().settings, { kind: 'local' }, false)
}

/** Where an HTML file opens as a page, or null when it opens as a file. `systemDefault`: this
 *  computer can launch it and it is neither client-local nor host-granted. */
export function htmlPageDestination(
  filePath: string,
  deps: {
    explicitDestination?: ExplicitFileOpenDestination
    browserDestination?: HttpLinkDestination
  },
  route: { systemDefault: boolean; explicitGroupRequest: boolean; openWithSystemDefault: boolean }
): HttpLinkDestination | null {
  if (
    !route.systemDefault ||
    route.explicitGroupRequest ||
    deps.explicitDestination === 'editor' ||
    !isHtmlFilePath(filePath)
  ) {
    return null
  }
  if (deps.explicitDestination === 'orca-browser') {
    return 'orca'
  }
  if (deps.browserDestination) {
    return deps.browserDestination
  }
  const { primary, alternate } = localHtmlFileDestinations()
  return route.openWithSystemDefault && alternate ? alternate : primary
}
