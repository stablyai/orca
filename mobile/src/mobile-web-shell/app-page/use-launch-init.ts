import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { AppState, Platform } from 'react-native'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'
import { mintShellSessionId } from '../session/shell-session-id'
import { useAppLeavesForeground } from '../session/use-app-leaves-foreground'

// Facts come in bursts while computers connect.
const SETTLE_MS = 1_000

/**
 * Keeps the answer this page would get if the app started now, so the next launch can give it before the app
 * runs. Null while another screen covers the page: the next launch may open that one instead.
 */
export function useLaunchInit(args: {
  host: RefObject<BridgeHost | null>
  pathname: string
  params: () => Record<string, string>
  inView: boolean
  /** Anything the answer is built from; a new value saves it again. */
  facts: unknown
  save: ((init: unknown, picture: boolean) => void) | undefined
}): (picture?: boolean) => void {
  const latest = useRef(args)
  useLayoutEffect(() => {
    latest.current = args
  })
  // A picture taken on the way out is of this moment; it is out of date once the user is back.
  const pictured = useRef(false)
  const saveNow = useCallback((picture = pictured.current): void => {
    pictured.current = picture
    const { host, pathname, params, inView, save } = latest.current
    if (save === undefined) {
      return
    }
    const route = { pathname, params: params() }
    const init = inView ? (host.current?.initFor(mintShellSessionId(), route) ?? null) : null
    // The next launch has sent nothing yet.
    const lasting = (key: string, value: unknown) => (key === 'sentWorkspaces' ? undefined : value)
    save(init === null ? null : JSON.parse(init, lasting), picture)
  }, [])
  useAppLeavesForeground(() => saveNow())
  useEffect(() => {
    const back = (): void => {
      if (pictured.current) {
        saveNow(false)
      }
    }
    const stops = [
      AppState.addEventListener('change', (next) => next === 'active' && back()),
      // Android's Recents and shade leave the app active; only the window tells.
      ...(Platform.OS === 'android' ? [AppState.addEventListener('focus', back)] : [])
    ]
    return () => stops.forEach((stop) => stop.remove())
  }, [saveNow])
  const { inView, facts } = args
  const saves = args.save !== undefined
  useEffect(() => {
    if (!saves) {
      return
    }
    const timer = setTimeout(() => saveNow(), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [facts, inView, saveNow, saves])
  return saveNow
}
