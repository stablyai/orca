import { useCallback, useContext, useMemo } from 'react'
import { useCanGoBack, useNavigation, useRouter } from 'expo-router'
import { holdSessionLeave } from '../session/session-leave-guard'
import {
  BRIDGE_MAX_ROUTE_HREF_CHARS,
  BRIDGE_MAX_ROUTE_PARAM_CHARS,
  BRIDGE_ROUTE_HREF_PATTERN
} from '../mobile-web-shell/bridge/protocol/bridge-caps'
import {
  BRIDGE_BACK_OR_HOME_GRANT,
  BRIDGE_RELAYED_GROUP_ROUTE_GRANT,
  BRIDGE_SESSION_PANE_RETURN_GRANT
} from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { matchesRoutePattern } from '../mobile-web-shell/routing/page-route-policy'
import type { BridgeRpcClient } from '../mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { forgetLastPush, repeatsLastPush } from './repeated-push'
import { stringifyRouteHref, type RouterHref } from './route-href'
import { RouteLeftContext } from './route-shown'
import { useBackClaim } from './use-back-claim.web'
import { leaveHostRoute } from '../host-route-exit'
import { BesideListContext, openBeside, opensBesideNow, standsBeside } from './open-beside.web'
import { isSettingsPage, SETTINGS_PATH } from '../settings/settings-pages'
import { WorkspacePeerContext, workspacePeerHref } from './workspace-peer-route'
import type { RouteHandoff, ShellSessionHandoff } from './route-handoff'
import {
  BRIDGE_WORKSPACE_PEER_ROUTES_GRANT,
  acceptsWorkspacePeerHref
} from '../mobile-web-shell/bridge/page-lifecycle/workspace-peer-route-support'

function pathnameOf(href: string): string {
  const cut = href.search(/[?#]/)
  return cut === -1 ? href : href.slice(0, cut)
}

export type RouteHandoffOutcome = 'local' | 'handed-off' | 'refused'

// Inspect parameter tuples: assignability alone treats no-arg back/dismissAll/reload as href-taking functions.
// Require the first parameter to accept any href so string-literal options (setTransitionMode) do not count.
type TakesHref<TMember> = TMember extends (...args: infer TArgs) => unknown
  ? TArgs extends [RouterHref, ...unknown[]]
    ? RouterHref extends TArgs[0]
      ? true
      : false
    : false
  : false

// Derive target-taking members from Expo so an upgrade adding one fails the pin until handoff policy covers it.
type HrefTakingRouterMember = {
  [K in keyof RouteHandoff]-?: TakesHref<RouteHandoff[K]> extends true ? K : never
}[keyof RouteHandoff]

export const WRAPPED_HREF_MEMBERS = [
  'push',
  'replace',
  'navigate',
  'dismissTo',
  'prefetch'
] as const

type WrappedHrefMember = (typeof WRAPPED_HREF_MEMBERS)[number]

// Pin both directions to catch unwrapped new members and obsolete wrapper names.
type AssertExtends<TNarrow extends TWide, TWide> = TNarrow
type PinnedMembersAreHrefTaking = AssertExtends<WrappedHrefMember, HrefTakingRouterMember>
type HrefTakingMembersArePinned = AssertExtends<HrefTakingRouterMember, WrappedHrefMember>
export type RouteHandoffMemberPin = [PinnedMembersAreHrefTaking, HrefTakingMembersArePinned]

export type RouteHandoffRefusal = 'malformed-href' | 'shell-refused'

// Warn once per reason per memoized hook instance, not per document. A fault notify would trigger recovery for a navigation refusal, so keep it diagnostic.
export function createRefusalReporter(): (reason: RouteHandoffRefusal, target: string) => void {
  const reported = new Set<RouteHandoffRefusal>()
  return (reason, target) => {
    if (reported.has(reason)) {
      return
    }
    reported.add(reason)
    console.warn('[page-bridge] route-handoff-refused', { reason, target })
  }
}

// Require listed patterns and grant coverage because local targets retain the opener’s authority. Missing pairs preserve older shells; a present list lacking this target cannot justify a local hop.
export function servedHere(client: BridgeRpcClient, target: string): boolean {
  // An app page shows one screen; even its own path with other params is another entry on the app's stack.
  const pathname = pathnameOf(target)
  if (readPageComputers() !== null) {
    // Beside Home, one computer's screen leads to the next, or back to nothing.
    return (
      window.location.pathname.startsWith('/h/') && (pathname === '/' || standsBeside(pathname))
    )
  }
  const session = client.getShellSession()
  const pattern = (session?.pageRoutes ?? []).find((candidate) =>
    matchesRoutePattern(pathname, candidate)
  )
  if (pattern === undefined) {
    return false
  }
  const pairs = session?.pageRouteGrants ?? null
  if (pairs === null) {
    return true
  }
  const declared = pairs.find((entry) => entry.pathname === pattern)
  if (declared === undefined) {
    return false
  }
  const held = session?.grants.native ?? []
  return declared.grants.every((grant) => held.includes(grant))
}

// 'local' leaves the navigation to the caller; anything else has already gone to the shell or been refused.
export function handOffRoute(
  client: BridgeRpcClient,
  target: string,
  report: (reason: RouteHandoffRefusal, target: string) => void,
  replace = false
): RouteHandoffOutcome {
  if (
    !acceptsWorkspacePeerHref(
      target,
      (client.getShellSession()?.grants.native ?? []).includes(BRIDGE_WORKSPACE_PEER_ROUTES_GRANT)
    )
  ) {
    report('shell-refused', target)
    return 'refused'
  }
  return servedHere(client, target) ? 'local' : postRouteToShell(client, target, report, replace)
}

const GROUP_ROUTE_PATHNAME = /^\/h\/[^/]+\/group\/[^/]+\/?$/

function isRelayedGroupHref(href: string): boolean {
  const queryStart = href.indexOf('?')
  if (queryStart === -1 || !GROUP_ROUTE_PATHNAME.test(href.slice(0, queryStart))) {
    return false
  }
  const hashStart = href.indexOf('#', queryStart)
  const search =
    hashStart === -1 ? href.slice(queryStart + 1) : href.slice(queryStart + 1, hashStart)
  return Boolean(new URLSearchParams(search).get('executionHost'))
}

function postRouteToShell(
  client: BridgeRpcClient,
  target: string,
  report: (reason: RouteHandoffRefusal, target: string) => void,
  replace = false
): Exclude<RouteHandoffOutcome, 'local'> {
  // Validate the full href before posting: send success cannot prove shell acceptance, and pathname matching alone ignores refused fragments.
  if (target.length > BRIDGE_MAX_ROUTE_HREF_CHARS || !BRIDGE_ROUTE_HREF_PATTERN.test(target)) {
    report('malformed-href', target)
    return 'refused'
  }
  // Older native shells drop executionHost on /group/ routes and would open the paired computer instead.
  if (
    isRelayedGroupHref(target) &&
    !(client.getShellSession()?.grants.native ?? []).includes(BRIDGE_RELAYED_GROUP_ROUTE_GRANT)
  ) {
    report('shell-refused', target)
    return 'refused'
  }
  if (!client.notifyNavigate(target, replace)) {
    report('shell-refused', target)
    return 'refused'
  }
  return 'handed-off'
}

// Beside Settings' list there is nothing between a page and leaving; Home's side empties first.
const isOnList = (list: string): boolean =>
  window.location.pathname === list || (list === SETTINGS_PATH && opensBesideNow())

// Keep only served/authorized targets local; hand others to native and stay put on refusal so unsupported native screens cannot mount under RN Web.
// Local calls retain router options; handoff carries only href. Prefetch never opens native screens, while Back uses the stack that can actually pop.
export function useRouteHandoff(): RouteHandoff {
  const client = usePageBridgeClient()
  const peer = useContext(WorkspacePeerContext)
  const list = useContext(BesideListContext)
  const router = useRouter()
  const hasLeft = useContext(RouteLeftContext)
  const canGoBack = useCanGoBack()
  // Recheck at the press because claim and Back cross separately; false returns a stale claim’s press to native.
  useBackClaim(
    canGoBack || list !== null
      ? () => {
          if (router.canGoBack()) {
            router.back()
          } else if (list !== null && !isOnList(list)) {
            router.replace(list)
          } else {
            return false
          }
          return true
        }
      : null,
    // Every caller holds one of these, so a late-mounted one must not pop past its screen's leave guard or open sheet.
    'default-pop'
  )

  return useMemo<RouteHandoff>(() => {
    const report = createRefusalReporter()
    const handOff = (href: RouterHref, replace = false): RouteHandoffOutcome => {
      let target = stringifyRouteHref(workspacePeerHref(href, peer))
      // Only the shell has a route budget. Local navigation keeps the original heading.
      if (
        typeof href !== 'string' &&
        href.pathname === '/h/[hostId]/files/preview/[worktreeId]' &&
        typeof href.params?.anchor === 'string' &&
        (href.params.anchor.length > BRIDGE_MAX_ROUTE_PARAM_CHARS ||
          target.length > BRIDGE_MAX_ROUTE_HREF_CHARS)
      ) {
        const { anchor: _anchor, ...params } = href.params
        target = stringifyRouteHref(workspacePeerHref({ ...href, params }, peer))
      }
      if (list === SETTINGS_PATH && isSettingsPage(target)) {
        return 'local'
      }
      return list === null && openBeside(target)
        ? 'handed-off'
        : handOffRoute(client, target, report, replace)
    }
    return {
      ...router,
      push: (href, options) => {
        // An answer that comes as its screen slides away must not open over the one it was left for.
        if (hasLeft() || repeatsLastPush(stringifyRouteHref(href))) {
          return
        }
        const outcome = handOff(href)
        if (outcome === 'local') {
          router.push(workspacePeerHref(href, peer), options)
        } else if (outcome === 'refused') {
          forgetLastPush()
        }
      },
      // Native handoff uses push; Expo’s existing-screen collapse applies only within this document.
      navigate: (href, options) => {
        if (handOff(href) === 'local') {
          router.navigate(workspacePeerHref(href, peer), options)
        }
      },
      // Native replace would drop this whole document, so with in-page history the top entry is popped here and the target pushed over the rest.
      replace: (href, options) => {
        const inPageHistory = router.canGoBack()
        const outcome = handOff(href, !inPageHistory)
        if (outcome === 'local') {
          router.replace(workspacePeerHref(href, peer), options)
        } else if (outcome === 'handed-off' && inPageHistory) {
          router.back()
        }
      },
      // Pop in-page history when present; otherwise ask native, with local no-op fallback if posting is unavailable.
      back: () => {
        // The first screen beside a list has only the list behind it.
        if (list !== null && !router.canGoBack() && !isOnList(list)) {
          router.replace(list)
          return
        }
        if (router.canGoBack() || !client.notifyNavigateBack()) {
          router.back()
        }
      },
      dismissTo: (href, options) => {
        if (handOff(href) === 'local') {
          router.dismissTo(workspacePeerHref(href, peer), options)
        }
      },
      // Prefetch only local targets: handing a background load to native navigate would open a screen nobody requested.
      prefetch: (href) => {
        if (servedHere(client, stringifyRouteHref(href))) {
          router.prefetch(workspacePeerHref(href, peer))
        }
      }
    }
  }, [client, hasLeft, router, peer, list])
}

// The session to return to is an entry on the native stack, so the shell is asked even for a target this document serves.
export function useShellSessionHandoff(): ShellSessionHandoff {
  const client = usePageBridgeClient()
  const peer = useContext(WorkspacePeerContext)
  return useMemo(() => {
    const report = createRefusalReporter()
    return {
      returns: () => {
        const held = client.getShellSession()?.grants.native ?? []
        return held.includes(BRIDGE_SESSION_PANE_RETURN_GRANT) && held.includes('navigate')
      },
      open: (href) => {
        postRouteToShell(client, stringifyRouteHref(workspacePeerHref(href, peer)), report)
      }
    }
  }, [client, peer])
}

/** Back out of a host's list, to whatever opened the host. The sidebar shares its page with the
 *  session beside it, so its Back leaves the whole page. */
export function useLeaveHostList(embedded: boolean): () => void {
  const client = usePageBridgeClient()
  const router = useRouteHandoff()
  return useCallback(() => {
    // Beside Home, Home is that list, and leaving empties this side.
    if (readPageComputers() !== null) {
      router.dismissTo('/')
      return
    }
    if (!embedded && router.canGoBack()) {
      router.back()
      return
    }
    const held = client.getShellSession()?.grants.native ?? []
    if (!held.includes(BRIDGE_BACK_OR_HOME_GRANT) || !client.notifyNavigateBack()) {
      leaveHostRoute(router)
    }
  }, [client, embedded, router])
}

// With nothing beneath both in the page, the shell leaves the page, as the screen beneath's own Back would.
export function useBackPastBeneath(): () => void {
  const client = usePageBridgeClient()
  const router = useRouter()
  const navigation = useNavigation()
  const list = useContext(BesideListContext)
  return useCallback(() => {
    if ((navigation.getState()?.index ?? 0) >= 2) {
      router.dismiss(2)
    } else if (list !== null) {
      // Only the list is beneath both.
      router.dismissAll()
      router.replace(list)
    } else if (!holdSessionLeave('shell') && !client.notifyNavigateBack()) {
      router.back()
    }
  }, [list, client, navigation, router])
}
