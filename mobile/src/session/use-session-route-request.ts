import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState
} from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import type { BridgeClearableRouteParam } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { BackClaimScopeContext } from '../navigation/route-shown'
import { HOST_SESSION_ROUTE } from '../navigation/host-stack-navigation'
import { isSameScreen } from '../navigation/host-stack-route-match'
import {
  hostStackOf,
  stringParams,
  type StackNavigation
} from './agent-launch/launched-agent-opener'
import { useOwnsShellRequest } from './session-shell-request'
import { BotHomeEntry } from './bot-home-entry'

type Params = Readonly<Record<string, string | string[] | undefined>>
function routeRequest(param: BridgeClearableRouteParam, value: string, params?: Params) {
  const guarded = param === 'expectedBotRuntimeId' || param === 'paneKey'
  const runtime = guarded && firstParam(params?.expectedBotRuntimeId)
  return {
    value,
    guard: runtime ? firstParam(params?.paneIntent) || runtime : undefined,
    waitForPane: Boolean(runtime && firstParam(params?.paneKey)),
    sourceId: runtime ? firstParam(params?.expectedBotSourceId) : undefined
  }
}

/** Whether this screen is its workspace's top one. A chat opened over its bot's item leaves two, and a
 *  request the shell sends must act once. */
export function isTopSessionScreen(
  stack: ReturnType<typeof hostStackOf>['stack'],
  key: string | null
): boolean {
  const own = stack.find((entry) => entry.key === key)
  const session = own && { name: HOST_SESSION_ROUTE, params: stringParams(own) }
  return (
    !session ||
    stack.findLast(
      (entry) =>
        entry.name === HOST_SESSION_ROUTE &&
        isSameScreen({ name: entry.name, params: stringParams(entry) }, session)
    )?.key === key
  )
}

/** Keep an arrival after its route acknowledgement, until the consumer applies it. With
 *  `intentParam`, each new intent delivers its own `param`, or an empty request when it has none,
 *  ending an earlier one; acknowledgements and echoes carry the same intent and change nothing. A
 *  shell update without an intent counts as new when its `paneParam` request changed. */
export function useSessionRouteRequest(
  param: BridgeClearableRouteParam,
  intentParam?: string,
  paneParam?: BridgeClearableRouteParam,
  admittedIntent?: string
) {
  const client = usePageBridgeClient()
  const entry = useContext(BotHomeEntry)
  const admitted = admittedIntent ?? entry?.intent
  const navigation = useNavigation<
    StackNavigation & { setParams: (params: Record<string, undefined>) => void }
  >()
  const screenKey = useContext(BackClaimScopeContext)
  const search = useLocalSearchParams<Record<string, string | string[]>>()
  const urlValue = firstParam(search[param]) || null
  const fromUrl = useEffectEvent((value: string) => routeRequest(param, value, search))
  const urlIntent = (intentParam && firstParam(search[intentParam])) || null
  // Only the screen holding the shell route's request reads it; every other screen reads its own URL.
  const ownsShellRequest = useOwnsShellRequest()
  const shellParams = ownsShellRequest ? client.getShellSession()?.route?.params : undefined
  const shellIntent = (intentParam && shellParams?.[intentParam]) || null
  // A shell route naming an intent is the latest request: its item, or none, beats the boot URL's.
  const seed = shellParams?.[param] || (shellIntent ? null : urlValue)
  const [request, setRequest] = useState(() =>
    seed ? routeRequest(param, seed, shellParams?.[param] ? shellParams : search) : null
  )
  const [completed, complete] = useState<typeof request>(null)
  const applied = useRef(seed)
  const mountUrlValue = useRef(urlValue)
  const mountUrlIntent = useRef(urlIntent)
  const intent = useRef(shellIntent || urlIntent)
  const pane = useRef((paneParam && shellParams?.[paneParam]) || null)
  const paneChanges = useRef(0)
  const record = useCallback((next: ReturnType<typeof routeRequest>, fresh = false) => {
    if (fresh || applied.current !== next.value) {
      applied.current = next.value
      setRequest(next)
    }
  }, [])
  // True when `next` starts a new intent; one that names no value ends the earlier request.
  const startsIntent = useCallback(
    (next: string | null, value: string | null) => {
      if (!next || next === intent.current) {
        return false
      }
      intent.current = next
      if (!value) {
        applied.current = null
        // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: a one-shot request handed over by the router URL or the shell bridge, recorded once per intent as its URL param is cleared, like `record`.
        setRequest(routeRequest(param, ''))
      }
      return true
    },
    [param]
  )

  useEffect(() => {
    // The URL's intent at mount is covered by the seed; only a later one is a new request.
    const fresh = urlIntent !== mountUrlIntent.current && startsIntent(urlIntent, urlValue)
    if (urlValue === null) {
      mountUrlValue.current = null
      return
    }
    const next = fromUrl(urlValue)
    if (fresh || urlValue !== mountUrlValue.current) {
      mountUrlValue.current = urlValue
      record(next, true)
    }
    if (!next.guard) {
      navigation.setParams({ [param]: undefined })
    }
  }, [navigation, param, record, startsIntent, urlIntent, urlValue])

  useEffect(() => {
    const initialParams = ownsShellRequest ? client.getShellSession()?.route?.params : undefined
    const initial = initialParams?.[param]
    if (initial && !routeRequest(param, initial, initialParams).guard) {
      client.clearRouteParam(param, initial)
    }
    return client.onRouteUpdate((route) => {
      const value = route?.params?.[param] ?? ''
      const routeIntent = (intentParam && route?.params?.[intentParam]) || null
      const routePane = (paneParam && route?.params?.[paneParam]) || null
      if (!isTopSessionScreen(hostStackOf(navigation).stack, screenKey)) {
        // Seen, so uncovering this screen doesn't act on it either.
        pane.current = routePane
        intent.current = routeIntent ?? intent.current
        applied.current = value || null
        return
      }
      // Without an intent, a changed pane request is new; clearing or repeating it is not.
      const paneChanged = routePane !== null && routePane !== pane.current
      pane.current = routePane
      const fresh = routeIntent
        ? startsIntent(routeIntent, value)
        : paneChanged && startsIntent(`pane:${(paneChanges.current += 1)}`, value)
      if (value === '') {
        applied.current = null
        return
      }
      const next = routeRequest(param, value, route?.params)
      if (!next.guard) {
        client.clearRouteParam(param, value)
      }
      if (fresh) {
        applied.current = null
      }
      record(next)
    })
  }, [
    client,
    intentParam,
    navigation,
    ownsShellRequest,
    paneParam,
    param,
    record,
    screenKey,
    startsIntent
  ])
  // Keep the route for a replacement document until admission and the requested pane have settled.
  useEffect(() => {
    if (
      !request?.guard ||
      admitted !== request.guard ||
      (request.waitForPane && request !== completed)
    ) {
      return
    }
    const held = client.getShellSession()?.route?.params
    if (
      held?.[param] === request.value &&
      routeRequest(param, request.value, held).guard === admitted
    ) {
      // One request can share both its runtime and its pane with the next tap.
      if (held.paneIntent) {
        client.clearRouteParam('paneIntent', request.guard)
      } else {
        client.clearRouteParam(param, request.value)
      }
    }
    if (urlValue === request.value && fromUrl(request.value).guard === admitted) {
      navigation.setParams({
        expectedBotRuntimeId: undefined,
        expectedBotSourceId: undefined,
        paneKey: undefined
      })
    }
  }, [admitted, client, completed, navigation, param, request, urlValue])
  return useMemo<(NonNullable<typeof request> & { acknowledge?: () => void }) | null>(() => {
    if (param !== 'paneKey' || !request?.guard) {
      return request
    }
    return request.guard === admitted ? { ...request, acknowledge: () => complete(request) } : null
  }, [admitted, param, request])
}
