import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import type { BridgeClearableRouteParam } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useOwnsShellRequest } from './session-shell-request'
import { BotHomeEntry } from './bot-home-entry'

type Params = Readonly<Record<string, string | string[] | undefined>>
function routeRequest(param: BridgeClearableRouteParam, value: string, params?: Params) {
  const guarded = param === 'expectedBotRuntimeId' || param === 'paneKey'
  const runtime = guarded && firstParam(params?.expectedBotRuntimeId)
  return {
    value,
    guard: runtime ? firstParam(params?.paneIntent) || runtime : undefined,
    sourceId: runtime ? firstParam(params?.expectedBotSourceId) : undefined
  }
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
  const [request, setRequest] = useState(() =>
    seed ? routeRequest(param, seed, shellParams?.[param] ? shellParams : search) : null
  )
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
  }, [client, intentParam, ownsShellRequest, paneParam, param, record, startsIntent])
  // A document replacement must retry an unfulfilled request. Only acknowledge after admission.
  useEffect(() => {
    if (!request?.guard || admitted !== request.guard) {
      return
    }
    const held = client.getShellSession()?.route?.params
    if (
      held?.[param] === request.value &&
      routeRequest(param, request.value, held).guard === admitted
    ) {
      client.clearRouteParam(param, request.value)
    }
    if (urlValue === request.value && fromUrl(request.value).guard === admitted) {
      navigation.setParams(
        param === 'expectedBotRuntimeId'
          ? { expectedBotRuntimeId: undefined, expectedBotSourceId: undefined }
          : { [param]: undefined }
      )
    }
  }, [admitted, client, navigation, param, request, urlValue])
  return param === 'paneKey' && request?.guard && request.guard !== admitted ? null : request
}
