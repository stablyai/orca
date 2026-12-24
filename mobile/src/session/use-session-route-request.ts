import { use, useCallback, useEffect, useRef, useState } from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { trailPaneOf } from '../navigation/restore/session-trail-pane'
import { BackClaimScopeContext } from '../navigation/route-shown'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import type { BridgeClearableRouteParam } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useOwnsShellRequest } from './session-shell-request'

/** Keep an arrival after its route acknowledgement, until the consumer applies it. With
 *  `intentParam`, each new intent delivers its own `param`, or an empty request when it has none,
 *  ending an earlier one; acknowledgements and echoes carry the same intent and change nothing. A
 *  shell update without an intent counts as new when its `paneParam` request changed. */
export function useSessionRouteRequest(
  param: BridgeClearableRouteParam,
  intentParam?: string,
  paneParam?: BridgeClearableRouteParam
) {
  const client = usePageBridgeClient()
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
  const search = useLocalSearchParams<Record<string, string | string[]>>()
  const urlValue = firstParam(search[param]) || null
  const urlIntent = (intentParam && firstParam(search[intentParam])) || null
  // Only the screen holding the shell route's request reads it; every other screen reads its own URL.
  const ownsShellRequest = useOwnsShellRequest()
  const shellParams = ownsShellRequest ? client.getShellSession()?.route?.params : undefined
  const shellIntent = (intentParam && shellParams?.[intentParam]) || null
  const routeKey = use(BackClaimScopeContext)
  // A shell route naming an intent is the latest request: its item, or none, beats the boot URL's.
  // A rebuilt screen's URL pane is not a boot request but what it last showed.
  const restored = routeKey !== null && urlValue !== null && trailPaneOf(routeKey) === urlValue
  const seed = shellParams?.[param] || (shellIntent && !restored ? null : urlValue)
  const [request, setRequest] = useState<{ value: string; restored?: boolean } | null>(() =>
    seed ? { value: seed, restored: restored && !shellParams?.[param] } : null
  )
  const applied = useRef(seed)
  const mountUrlValue = useRef(urlValue)
  const mountUrlIntent = useRef(urlIntent)
  const intent = useRef(shellIntent || urlIntent)
  const pane = useRef((paneParam && shellParams?.[paneParam]) || null)
  const paneChanges = useRef(0)
  const record = useCallback((value: string, fromUrl = false) => {
    if (fromUrl || applied.current !== value) {
      applied.current = value
      setRequest({ value })
    }
  }, [])
  // True when `next` starts a new intent; one that names no value ends the earlier request.
  const startsIntent = useCallback((next: string | null, value: string | null) => {
    if (!next || next === intent.current) {
      return false
    }
    intent.current = next
    if (!value) {
      applied.current = null
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: a one-shot request handed over by the router URL or the shell bridge, recorded once per intent as its URL param is cleared, like `record`.
      setRequest({ value: '' })
    }
    return true
  }, [])

  useEffect(() => {
    // The URL's intent at mount is covered by the seed; only a later one is a new request.
    const fresh = urlIntent !== mountUrlIntent.current && startsIntent(urlIntent, urlValue)
    if (urlValue === null) {
      mountUrlValue.current = null
      return
    }
    if (fresh || urlValue !== mountUrlValue.current) {
      record(urlValue, true)
    }
    navigation.setParams({ [param]: undefined })
  }, [navigation, param, record, startsIntent, urlIntent, urlValue])

  useEffect(() => {
    const initial = ownsShellRequest ? client.getShellSession()?.route?.params?.[param] : undefined
    if (initial) {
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
      client.clearRouteParam(param, value)
      if (fresh) {
        applied.current = null
      }
      record(value)
    })
  }, [client, intentParam, ownsShellRequest, paneParam, param, record, startsIntent])
  return request
}
