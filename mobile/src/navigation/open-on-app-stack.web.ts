import type { Href } from 'expo-router'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import type { HostStackRouteTarget } from './host-stack-navigation'
import { openBeside } from './open-beside.web'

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
  const openOverHome = (): void => {
    void computers
      .act({ action: 'open-computer-screen', hostId, name, params, inHostDocument })
      .catch((error: unknown) =>
        console.warn('[app-page] the app did not open a screen', { error })
      )
  }
  const beside = openBeside({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stack screen's name is its path under /h.
    href: { pathname: `/h/${name}`, params: { ...params, hostId } } as Href,
    hostId,
    worktreeId: params.worktreeId ?? '',
    paneKey: params.paneKey ?? '',
    openOverHome
  })
  if (!beside) {
    openOverHome()
  }
  return true
}
