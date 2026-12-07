import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import { firstParam } from '../navigation/route-param-reader'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import type { BridgeClearableRouteParam } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import {
  SESSION_PANE_CANCELLED_INTENT_PARAM,
  SESSION_PANE_INTENT_PARAM
} from './session-pane-intent'

export type SessionRouteRequest = Readonly<{ value: string; intent: string | null }>

const MAX_REMEMBERED_INTENTS = 32

function rememberBoundedMapEntry(map: Map<string, string>, key: string, value: string): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_REMEMBERED_INTENTS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}

function rememberBoundedSetEntry(set: Set<string>, key: string): void {
  set.delete(key)
  set.add(key)
  if (set.size > MAX_REMEMBERED_INTENTS) {
    const oldest = set.values().next().value
    if (oldest !== undefined) {
      set.delete(oldest)
    }
  }
}

/** Keep an arrival after its route acknowledgement, until the consumer applies it. With
 *  `intentParam`, each new intent delivers its own `param`, or an empty request when it has none,
 *  ending an earlier one; acknowledgements and echoes carry the same intent and change nothing,
 *  while explicit `paneCancelledIntent` invalidates a matching retained request. A shell update
 *  without an intent counts as new when its `paneParam` request changed. */
export function useSessionRouteRequest(
  param: BridgeClearableRouteParam,
  intentParam?: string,
  paneParam?: BridgeClearableRouteParam
): SessionRouteRequest | null {
  const client = usePageBridgeClient()
  const navigation = useNavigation<{ setParams: (params: Record<string, undefined>) => void }>()
  const search = useLocalSearchParams<Record<string, string | string[]>>()
  const effectiveIntentParam =
    intentParam ?? (param === 'paneKey' ? SESSION_PANE_INTENT_PARAM : undefined)
  const urlValue = firstParam(search[param]) || null
  const urlIntent = (effectiveIntentParam && firstParam(search[effectiveIntentParam])) || null
  const shellParams = client.getShellSession()?.route?.params
  const shellIntent = (effectiveIntentParam && shellParams?.[effectiveIntentParam]) || null
  const shellCancelledIntent =
    (effectiveIntentParam && shellParams?.[SESSION_PANE_CANCELLED_INTENT_PARAM]) || null
  // A shell route naming an intent is the latest request: its item, or none, beats the boot URL's.
  const rawSeed = shellParams?.[param] || (shellIntent ? null : urlValue)
  const rawSeedIntent = shellParams?.[param] ? shellIntent : shellIntent ? null : urlIntent
  const seedCancelled = rawSeedIntent !== null && rawSeedIntent === shellCancelledIntent
  const seed = seedCancelled ? null : rawSeed
  const seedIntent = seedCancelled ? null : rawSeedIntent
  const initialRequest: SessionRouteRequest | null = seed
    ? { value: seed, intent: seedIntent }
    : null
  const [request, setRequest] = useState<SessionRouteRequest | null>(() => initialRequest)
  const currentRequest = useRef<SessionRouteRequest | null>(initialRequest)
  const transportValue = useRef<string | null>(seed)
  const recordedIntentValues = useRef<Map<string, string>>(
    new Map(seed && seedIntent ? [[seedIntent, seed]] : [])
  )
  const cancelledIntents = useRef<Set<string>>(
    new Set(shellCancelledIntent ? [shellCancelledIntent] : [])
  )
  const mountUrlValue = useRef(urlValue)
  const mountUrlIntent = useRef(urlIntent)
  const intent = useRef(shellIntent || urlIntent)
  const pane = useRef((paneParam && shellParams?.[paneParam]) || null)
  const paneChanges = useRef(0)

  const invalidateCancelledIntent = useCallback((cancelled: string | null) => {
    if (!cancelled) {
      return
    }
    rememberBoundedSetEntry(cancelledIntents.current, cancelled)
    if (currentRequest.current?.intent === cancelled) {
      currentRequest.current = null
      setRequest(null)
    }
  }, [])

  const record = useCallback((value: string, fromUrl = false, nextIntent: string | null = null) => {
    if (nextIntent !== null) {
      if (cancelledIntents.current.has(nextIntent)) {
        return
      }
      if (recordedIntentValues.current.get(nextIntent) === value) {
        transportValue.current = value
        return
      }
      rememberBoundedMapEntry(recordedIntentValues.current, nextIntent, value)
      transportValue.current = value
      const next: SessionRouteRequest = { value, intent: nextIntent }
      currentRequest.current = next
      setRequest(next)
      return
    }
    if (fromUrl || transportValue.current !== value) {
      transportValue.current = value
      const next: SessionRouteRequest = { value, intent: null }
      currentRequest.current = next
      setRequest(next)
    }
  }, [])

  // True when `next` starts a new intent; one that names no value ends the earlier request.
  const startsIntent = useCallback((next: string | null, value: string | null) => {
    if (!next || next === intent.current) {
      return false
    }
    intent.current = next
    if (!value) {
      transportValue.current = null
      if (cancelledIntents.current.has(next)) {
        currentRequest.current = null
        // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: explicit cancellation of a one-shot route request clears the retained request immediately.
        setRequest(null)
      } else {
        rememberBoundedMapEntry(recordedIntentValues.current, next, '')
        const empty: SessionRouteRequest = { value: '', intent: next }
        currentRequest.current = empty
        // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: a one-shot request handed over by the router URL or the shell bridge, recorded once per intent as its URL param is cleared, like `record`.
        setRequest(empty)
      }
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
      record(urlValue, true, urlIntent)
    }
    navigation.setParams({ [param]: undefined })
  }, [navigation, param, record, startsIntent, urlIntent, urlValue])

  useEffect(() => {
    const initialParams = client.getShellSession()?.route?.params
    const initial = initialParams?.[param]
    if (initial) {
      const initialIntent =
        (effectiveIntentParam && initialParams?.[effectiveIntentParam]) || undefined
      client.clearRouteParam(param, initial, initialIntent)
    }
    return client.onRouteUpdate((route) => {
      const value = route?.params?.[param] ?? ''
      const routeIntent = (effectiveIntentParam && route?.params?.[effectiveIntentParam]) || null
      const cancelledIntent =
        (effectiveIntentParam && route?.params?.[SESSION_PANE_CANCELLED_INTENT_PARAM]) || null
      if (cancelledIntent) {
        invalidateCancelledIntent(cancelledIntent)
      }
      const routePane = (paneParam && route?.params?.[paneParam]) || null
      // Without an intent, a changed pane request is new; clearing or repeating it is not.
      const paneChanged = routePane !== null && routePane !== pane.current
      pane.current = routePane
      const fresh = routeIntent
        ? startsIntent(routeIntent, value)
        : paneChanged && startsIntent(`pane:${(paneChanges.current += 1)}`, value)
      if (value === '') {
        transportValue.current = null
        return
      }
      client.clearRouteParam(param, value, routeIntent ?? undefined)
      if (routeIntent && cancelledIntents.current.has(routeIntent)) {
        return
      }
      if (fresh) {
        transportValue.current = null
      }
      record(value, false, routeIntent)
    })
  }, [
    client,
    effectiveIntentParam,
    invalidateCancelledIntent,
    paneParam,
    param,
    record,
    startsIntent
  ])
  return request
}
