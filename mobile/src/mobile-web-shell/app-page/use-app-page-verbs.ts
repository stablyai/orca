import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useNavigation, useRouter } from 'expo-router'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useOpenHostStackRoute } from '../../navigation/use-open-host-stack-route'
import { useNativeImageActions } from '../../platform/image-actions/native-image-actions'
import { useNativeDeviceVerbs } from '../../platform/use-native-device-verbs'
import { useRpcClientContext } from '../../transport/connection/client-context'
import {
  BRIDGE_APP_VERB,
  type BridgeAppComputer,
  type BridgeAppFacts
} from '../bridge/app-page/bridge-app-page'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import { serveAppAct } from './serve-app-act'

// How far from the edge a swipe back may start while something on the page is dragged sideways.
const EDGE_SWIPE = 32

// Answered per computer (serve-computer-verb.ts), or only on a computer's own page.
const COMPUTER_VERBS = [
  'native.storage.read',
  'native.pdf.view',
  'native.document.view',
  'native.file.share',
  'native.store.rows',
  'native.video.save',
  'native.browser.local',
  'native.browser.view'
] as const

const isComputerVerb = (verb: BridgeNativeVerb): verb is (typeof COMPUTER_VERBS)[number] =>
  COMPUTER_VERBS.some((known) => known === verb)

/** What the page may ask of the phone and the app, for the document `sessionId` names. */
export function useAppPageVerbs(args: {
  sessionId: string | null
  readFacts: () => BridgeAppFacts
  rereadComputers: () => Promise<BridgeAppComputer[] | null>
  /** Drawn behind the page in view, to take its place. */
  isWaiting: () => boolean
  keepLaunchPicture: () => void
  filled: () => void
}): (verb: BridgeNativeVerb, verbParams: unknown) => Promise<unknown> {
  const { sessionId } = args
  const router = useRouter()
  const navigation = useNavigation()
  const queryClient = useQueryClient()
  const connections = useRpcClientContext()
  const openHostStackRoute = useOpenHostStackRoute()
  const openInHostDocument = useOpenHostStackRoute(true)
  const serveDeviceVerb = useNativeDeviceVerbs(sessionId, '', false)
  const serveImageAction = useNativeImageActions(sessionId)

  // One that started over since must not be answered for the page before it.
  const liveSession = useRef(sessionId)
  useLayoutEffect(() => {
    liveSession.current = sessionId
    return () => {
      liveSession.current = null
    }
  }, [sessionId])
  // A page that starts over has not asked for this yet.
  useEffect(
    () => navigation.setOptions({ gestureResponseDistance: undefined }),
    [navigation, sessionId]
  )
  return (verb, verbParams) => {
    if (verb === BRIDGE_APP_VERB) {
      return serveAppAct(verbParams, {
        connections,
        queryClient,
        rereadComputers: args.rereadComputers,
        openPairing: (code) => router.push({ pathname: '/pair-confirm', params: { code } }),
        isPaired: (hostId) => args.readFacts().computers?.some(({ id }) => id === hostId) === true,
        isRemovable: (hostId) =>
          args.readFacts().computers?.find(({ id }) => id === hostId)?.removable === true,
        renewComputer: async (hostId) => {
          const host = (await loadHostCatalog()).find(({ id }) => id === hostId)
          if (
            host?.openedBy === undefined ||
            liveSession.current !== sessionId ||
            !navigation.isFocused()
          ) {
            return false
          }
          router.push({
            pathname: '/open-computer',
            params: { key: host.publicKeyB64, renew: '1' }
          })
          return true
        },
        isWaiting: args.isWaiting,
        keepLaunchPicture: args.keepLaunchPicture,
        backFromEdgeOnly: (on) =>
          navigation.setOptions({
            gestureResponseDistance: on ? { end: EDGE_SWIPE } : undefined
          }),
        filled: args.filled,
        openComputerScreen: (hostId, target, inHostDocument) =>
          (inHostDocument ? openInHostDocument : openHostStackRoute)(hostId, target)
      })
    }
    if (verb === 'native.image.act') {
      return serveImageAction(verbParams)
    }
    return isComputerVerb(verb)
      ? Promise.reject(new Error(`${verb} belongs to a computer`))
      : serveDeviceVerb(verb, verbParams)
  }
}
