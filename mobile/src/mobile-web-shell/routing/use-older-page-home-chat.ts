import { useEffect, useMemo, useState } from 'react'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { ensureBotHomeChat } from '../../bots/core/host-bots-read'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { MOBILE_WEB_PAGE_VERSION_CONFIRMS_HOME_CHAT } from '../../transport/web-bundle/mobile-web-bundle-compat'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  BRIDGE_OPEN_ROUTE_PARAM,
  type BridgeClearableRouteParam
} from '../bridge/page-lifecycle/bridge-route-update'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'

type Params = Readonly<Record<string, string>>

/** The session request a route makes: its own params, or those of the href it asks the page to open. */
function sessionRequest(route: BridgeInitRoute): { path: string | null; params: Params } {
  const open = route.params?.[BRIDGE_OPEN_ROUTE_PARAM]
  if (!open) {
    return { path: null, params: route.params ?? {} }
  }
  const [path = '', query = ''] = (open.split('#')[0] ?? '').split('?')
  return { path, params: Object.fromEntries(new URLSearchParams(query)) }
}

function withoutHomeChat(route: BridgeInitRoute): BridgeInitRoute {
  const {
    [BRIDGE_OPEN_ROUTE_PARAM]: _open,
    homeChat: _chat,
    paneKey: _pane,
    ...params
  } = route.params ?? {}
  return { ...route, params }
}

/** The route naming the Home Chat the host confirmed; without one, the bot opens on its last tab. */
function withConfirmedChat(route: BridgeInitRoute, sessionId: string | null): BridgeInitRoute {
  const { path, params } = sessionRequest(route)
  const { homeChat: _chat, paneKey: _pane, ...kept } = params
  const next = { ...kept, ...(sessionId ? { paneKey: chatPaneKey(sessionId) } : {}) }
  return path === null
    ? { ...route, params: next }
    : {
        ...route,
        params: {
          ...route.params,
          [BRIDGE_OPEN_ROUTE_PARAM]: `${path}?${new URLSearchParams(next).toString()}`
        }
      }
}

/** A page older than Home Chat confirmation would send to the listed chat unchecked, and which page
 *  loads is known only here, not at the tap. So the shell asks the host itself and hands that page
 *  the answer. Until then it is `held`: nobody can touch it, and without a `hostStatus` the bridge
 *  sends the host nothing from it. */
export function useOlderPageHomeChat(args: {
  route: BridgeInitRoute
  hostId: string
  pageVersion: number | null
  hostStatus: HostStatusReply | null
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
}): {
  route: BridgeInitRoute
  held: boolean
  hostStatus: HostStatusReply | null
  /** The listed chat once the host didn't confirm it: nothing held may be sent there. */
  replacedChat: string | null
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
} {
  const { route, hostId, pageVersion } = args
  const { client } = useHostClient(hostId)
  const [answer, setAnswer] = useState<{ request: string; sessionId: string | null } | null>(null)
  const older = pageVersion !== null && pageVersion < MOBILE_WEB_PAGE_VERSION_CONFIRMS_HOME_CHAT
  const { params } = sessionRequest(route)
  const homeChat = older ? params.homeChat : undefined
  const [botId, listedId = null] = homeChat?.split('/') ?? []
  const request = homeChat ? `${homeChat}\0${params.paneIntent ?? ''}` : null
  const executionHost =
    parseRoutableExecutionHostId(params.executionHost)?.id ?? LOCAL_EXECUTION_HOST_ID
  const confirmed = request !== null && answer?.request === request ? answer : null
  const held = request !== null && confirmed === null

  useEffect(() => {
    if (!held || !client || !botId || request === null) {
      return
    }
    let live = true
    const scoped =
      executionHost === LOCAL_EXECUTION_HOST_ID
        ? client
        : scopeRpcClientToExecutionHost(client, executionHost)
    void ensureBotHomeChat(scoped, botId).then(
      ({ sessionId }) => live && setAnswer({ request, sessionId })
    )
    return () => {
      live = false
    }
  }, [botId, client, executionHost, held, request])

  const pageRoute = useMemo(
    () =>
      held
        ? withoutHomeChat(route)
        : confirmed
          ? withConfirmedChat(route, confirmed.sessionId)
          : route,
    [confirmed, held, route]
  )
  return {
    route: pageRoute,
    held,
    replacedChat: confirmed && listedId !== confirmed.sessionId ? listedId : null,
    hostStatus: held ? null : args.hostStatus,
    onRouteParamClear: (param, value) => {
      const asked = route.params?.[param]
      if (!confirmed || !asked || value !== pageRoute.params?.[param]) {
        args.onRouteParamClear(param, value)
        return
      }
      // The page names what it was handed; the route still holds what the tap asked.
      args.onRouteParamClear(param, asked)
      if (param === 'paneKey' && route.params?.homeChat) {
        args.onRouteParamClear('homeChat', route.params.homeChat)
      }
    }
  }
}
