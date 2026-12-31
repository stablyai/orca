import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import type { HostStackRouteTarget } from './host-stack-navigation'
import { openBeside } from './open-beside.web'
import { stringifyRouteHref, type RouterHref } from './route-href'

/** An app page has no computer's screens of its own, so the app opens them over it, as from its own Home. */
export function openOnAppStack(
  hostId: string,
  target: HostStackRouteTarget,
  inHostDocument: boolean
): boolean {
  const computers = readPageComputers()
  if (computers === null) {
    return false
  }
  const { name, params } = target
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stack screen's name is its path under /h.
  const href = { pathname: `/h/${name}`, params: { ...params, hostId } } as RouterHref
  if (!openBeside(stringifyRouteHref(href))) {
    void computers
      .act({ action: 'open-computer-screen', hostId, name, params, inHostDocument })
      .catch((error: unknown) =>
        console.warn('[app-page] the app did not open a screen', { error })
      )
  }
  return true
}
