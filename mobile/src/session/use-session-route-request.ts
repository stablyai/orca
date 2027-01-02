import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import type { BridgeClearableRouteParam } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useOwnsShellRequest } from './session-shell-request'
import { BotHomeEntry } from './bot-home-entry'

type Params = Readonly<Record<string, string | string[] | undefined>>
// Module-wide so a remounted page never reuses a pane-change intent an earlier mount consumed.
let paneChanges = 0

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

/** Keep an arrival after its route acknowledgement, until the consumer applies it. With
 *  `intentParam`, each new intent delivers its own `param`, or an empty request when it has none,
 *  ending an earlier one; acknowledgements and echoes carry the same intent and change nothing. A
 *  shell update without an intent counts as new when its `paneParam` request changed. `intent`
 *  and `pane` name the request and pane that delivered the value, or null when none did. */
export function useSessionRouteRequest(
  param: BridgeClearableRouteParam,
  intentParam?: string,
  paneParam?: BridgeClearableRouteParam,
  admittedIntent?: string
) {
  const client = usePageBridgeClient()
  const entry = useContext(BotHomeEntry)
  const admitted = admittedIntent ?? entry?.intent
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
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
  const urlPane = (paneParam && firstParam(search[paneParam])) || null
  const intent = useRef(shellIntent || urlIntent)
  const delivered = useRef((paneParam && shellParams?.[paneParam]) || urlPane)
  const [request, setRequest] = useState(() =>
    seed
      ? {
          ...routeRequest(param, seed, shellParams?.[param] ? shellParams : search),
          intent: intent.current,
          pane: delivered.current
        }
      : null
  )
  // Read in the URL effect without re-running it on a pane change alone.
  const latestUrlPane = useRef(urlPane)
  useLayoutEffect(() => {
    latestUrlPane.current = urlPane
  })
  const [completed, complete] = useState<typeof request>(null)
  const applied = useRef(seed)
  const mountUrlValue = useRef(urlValue)
  const mountUrlIntent = useRef(urlIntent)
  const pane = useRef((paneParam && shellParams?.[paneParam]) || null)
  const record = useCallback((next: ReturnType<typeof routeRequest>, fresh = false) => {
    if (fresh || applied.current !== next.value) {
      applied.current = next.value
      setRequest({ ...next, intent: intent.current, pane: delivered.current })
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
        setRequest({ ...routeRequest(param, ''), intent: next, pane: delivered.current })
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
      delivered.current = latestUrlPane.current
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
      // Without an intent, a changed pane request is new; clearing or repeating it is not.
      const paneChanged = routePane !== null && routePane !== pane.current
      pane.current = routePane
      delivered.current = routePane
      const fresh = routeIntent
        ? startsIntent(routeIntent, value)
        : paneChanged && startsIntent(`pane:${(paneChanges += 1)}`, value)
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
  }, [client, intentParam, ownsShellRequest, paneParam, param, record, startsIntent])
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
