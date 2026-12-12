import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { BridgeNativeVerbRefusedError } from '../host-bridge/bridge-host-errors'
import type { RecentPhotosPresenter } from '../../platform/media-picking/native-recent-photos'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import { useNativeDeviceVerbs } from '../../platform/use-native-device-verbs'
import { MobileRecentPhotosSheet } from '../../session/native-chat/composer/attachments/MobileRecentPhotosSheet'

type Pending = { readonly settle: (ids: readonly string[]) => void }

// The shell shows recent photos over the page, so they are seen and chosen here and only the tapped ones are staged.
export function useNativeRecentPhotosSheet(sessionId: string | null): {
  present: RecentPhotosPresenter
  sheet: ReactNode
} {
  const navigation = useNavigation()
  const library = useMediaPicker().recentPhotos
  const [pending, setPending] = useState<Pending | null>(null)
  const [visible, setVisible] = useState(false)
  const pendingRef = useRef<Pending | null>(null)

  const present = useCallback<RecentPhotosPresenter>(() => {
    if (!library || !navigation.isFocused() || pendingRef.current) {
      return Promise.reject(
        new BridgeNativeVerbRefusedError(
          'native_verb_failed',
          'the Recent photos sheet is already open or the page is not on screen'
        )
      )
    }
    return new Promise((resolve) => {
      const next: Pending = {
        settle: (ids) => {
          if (pendingRef.current !== next) {
            return
          }
          pendingRef.current = null
          resolve(ids)
        }
      }
      pendingRef.current = next
      setPending(next)
      setVisible(true)
    })
  }, [library, navigation])

  // A replaced page or a screen pushed over it closes the sheet without a choice.
  const dismiss = useCallback(() => {
    pendingRef.current?.settle([])
    setVisible(false)
  }, [])
  useEffect(() => dismiss, [dismiss, sessionId])
  useFocusEffect(useCallback(() => dismiss, [dismiss]))

  const sheet =
    pending && library ? (
      <MobileRecentPhotosSheet
        visible={visible}
        library={library}
        onClose={() => setVisible(false)}
        onAttach={(ids) => pending.settle(ids)}
        onAfterClose={() => {
          pending.settle([])
          // A request presented after this sheet unmounted must keep its own sheet.
          setPending((current) => (current === pending ? null : current))
        }}
      />
    ) : null

  return { present, sheet }
}

/** A shell page's device verbs, with Recent photos drawn over the page. */
export function useShellDeviceVerbs(
  sessionId: string | null,
  hostId: string,
  reportsSkippedMedia: boolean
) {
  const recentPhotos = useNativeRecentPhotosSheet(sessionId)
  return {
    serve: useNativeDeviceVerbs(sessionId, hostId, reportsSkippedMedia, recentPhotos.present),
    sheet: recentPhotos.sheet
  }
}
