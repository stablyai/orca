import { translate } from '../i18n/mobile-i18n'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useFocusEffect, useNavigation } from 'expo-router'
import { useMobileSessionDictationSetup } from './use-mobile-session-dictation-setup'
import { triggerError } from '../platform/haptics/haptics'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { useMobileSessionDictationAutoSend } from './use-mobile-session-dictation-auto-send'
import {
  useMobileDictationDestination,
  useMobileDictationPreviews
} from '../dictation/use-mobile-dictation-destination'
import {
  dictationFailureMessage,
  isDictationSetupRequiredError,
  isDictationHostUpdateRefusal
} from '../dictation/mobile-dictation-setup'
import { useMobileDictationLeaveHold } from '../dictation/mobile-dictation-leave-hold'
import { useMobileDictationHost } from '../dictation/mobile-dictation-host'
import { mobileDictationShownOnScreen } from '../dictation/mobile-dictation-shown'
import { useDictationComputerName } from '../dictation/use-mobile-dictation-live'
import { nativeChatDictationCopy } from '../dictation/mobile-session-native-chat-dictation-copy'
import { dictationAnnounceCopy } from '../dictation/mobile-dictation-announce-copy'
import type {
  MobileDictationChat,
  MobileDictationScreenRoute,
  MobileScreenDictationScope
} from './mobile-screen-dictation-scope'
import { errorMessage } from '../../../src/shared/errors/error-message'

// A screen's side of the page's one dictation: start it here, show it in place while this screen is in front, and insert where it started.
export function useMobileScreenDictation(
  scope: MobileScreenDictationScope,
  nativeChatController: MobileDictationChat,
  sendLiveTerminalInput: (handle: string, bytes: string) => Promise<boolean>,
  route: MobileDictationScreenRoute,
  /** A page of this screen's own is in front of it (a session's agent Items), whose fields it fills. */
  ownPageInFront = false
) {
  const {
    hostId,
    worktreeId,
    client,
    connState,
    activeHandle,
    activeHandleRef,
    setShowDictationSetup,
    dictationRouteContextRef,
    flushPendingLiveInputBeforeExternalSend,
    canSend,
    showToast,
    router
  } = scope
  const { showNativeChat, showNativeChatRef } = nativeChatController
  const host = useMobileDictationHost()
  const computerName = useDictationComputerName(hostId)
  const { start: startHost } = host
  const sessionKey = route.key
  const routeName = route.name
  const [instance] = useState(() => ({}))
  // The screen's own navigation: bringing it back pops what was pushed over it, never another session's screen.
  const navigation = useNavigation()
  const [inFront, setInFront] = useState(() => navigation.isFocused())
  useFocusEffect(
    useCallback(() => {
      setInFront(true)
      return () => setInFront(false)
    }, [])
  )
  const shown = mobileDictationShownOnScreen({
    ownedHere: host.owner?.sessionKey === sessionKey,
    inFront: inFront || ownPageInFront
  })
  // Only the screen showing the dictation re-renders on its every word; the rest see one idle object and whether it is busy.
  const dictation = useSyncExternalStore(
    host.subscribe,
    shown ? host.getDictation : host.getIdleDictation
  )
  const [autoSend, stopDictation] = useMobileSessionDictationAutoSend(connState, route, host.stop)
  const busyElsewhere = useSyncExternalStore(host.subscribe, host.getUnderway) && !shown
  // A refusal only a newer Orca fixes names this screen's computer, or the server it runs on.
  const hostUpdate = useHostUpdateToast(hostId)
  // Share dictation error handling for start rejection and live errors so disabled host setup always opens the setup sheet.
  const reportDictationFailure = useCallback(
    (err: unknown) => {
      // The host reports here only what keeps nothing for Retry, such as no words, so the run ends.
      autoSend?.withdraw()
      const message = errorMessage(err)
      if (isDictationSetupRequiredError(message)) {
        setShowDictationSetup(true)
        return
      }
      triggerError()
      showToast({
        message: dictationFailureMessage(message, translate, hostUpdate.message),
        // A refusal only a newer Orca fixes carries the shared notice's Update.
        action: isDictationHostUpdateRefusal(message) ? hostUpdate.action : null
      })
    },
    [autoSend, hostUpdate, setShowDictationSetup, showToast]
  )

  const clipboard = useClipboardWriter()
  // The screen's toast is not read on the page, so where the words went is also spoken.
  const tell = (message: string) => {
    showToast(message)
    host.announce(message)
  }
  // A transcript its target refused must not vanish: keep it on the clipboard and say so.
  const keepUndeliveredDictation = (text: string) => {
    triggerError()
    void clipboard.writeText(text).then(
      () => tell(nativeChatDictationCopy.insertFailedCopied()),
      () => tell(nativeChatDictationCopy.insertFailed())
    )
  }

  const destination = useMobileDictationDestination(nativeChatController)
  // Chat dictation is inserted locally; a terminal's words are typed into it live, while it is the active one.
  const insertHere = (text: string, heard: { partial: boolean }): boolean => {
    if (destination.landsInChat(showNativeChatRef.current)) {
      const insert = (): boolean => destination.insertInChat(text)
      // Through the countdown's owner, so its draft watch knows these words are the dictation's own.
      if (autoSend?.insert(insert) ?? insert()) {
        // One announcement for the insert and the countdown it starts, if this dictation sends itself.
        host.announce(dictationAnnounceCopy.inserted(autoSend?.start(heard)?.delayMs))
      } else {
        keepUndeliveredDictation(text)
      }
      return true
    }
    const routeContext = dictationRouteContextRef.current
    const insertHandle = routeContext?.handle ?? activeHandleRef.current
    // Another terminal is in front: the host types the words into the one the dictation started in.
    if (insertHandle === null || insertHandle !== activeHandleRef.current) {
      return false
    }
    dictationRouteContextRef.current = null
    void (async () => {
      const sent =
        (await flushPendingLiveInputBeforeExternalSend(insertHandle)) &&
        (await sendLiveTerminalInput(insertHandle, text))
      // Live input lands in a terminal the keyboard may cover, so say where the words went.
      if (sent) {
        tell(nativeChatDictationCopy.inserted())
      } else {
        keepUndeliveredDictation(text)
      }
    })().catch(() => keepUndeliveredDictation(text))
    return true
  }

  const navigationRef = useRef(navigation)
  useLayoutEffect(() => {
    navigationRef.current = navigation
  })
  const screenRef = useRef({
    shown,
    insert: insertHere,
    reportFailure: reportDictationFailure,
    showToast
  })
  useLayoutEffect(() => {
    screenRef.current = {
      shown,
      insert: insertHere,
      reportFailure: reportDictationFailure,
      showToast
    }
  })
  const { attach, refresh } = host
  useEffect(
    () =>
      attach({
        instance,
        sessionKey,
        shown: () => screenRef.current.shown,
        insert: (text, heard) => screenRef.current.insert(text, heard),
        reportFailure: (err) => {
          dictationRouteContextRef.current = null
          screenRef.current.reportFailure(err)
        },
        toast: (message) => screenRef.current.showToast(message),
        bringToFront: (paneKey) => {
          const current = navigationRef.current
          // From this screen POP_TO starts at this route (the dispatch's source), so it stops here; merge keeps its params and swaps the pane.
          current?.dispatch({
            type: 'POP_TO',
            payload: {
              name: routeName,
              params: paneKey ? { paneKey } : undefined,
              merge: true
            },
            target: current.getState()?.key
          })
        }
      }),
    [attach, dictationRouteContextRef, instance, routeName, sessionKey]
  )
  // The pill reads shown() on the host's render.
  useEffect(() => refresh(), [refresh, shown])

  const {
    phoneDictation,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    autoSendDelayMs,
    readAutoSendDelayMs,
    dictationNeedsSetupRef,
    closeDictationSetup
  } = useMobileSessionDictationSetup(scope, inFront || ownPageInFront)
  // Starting needs the host (unless the phone hears chat itself), but a reconnect must not end a recording: the host keeps the session through it.
  const dictationCanStart = showNativeChat
    ? connState === 'connected' || phoneDictation.ready
    : canSend

  const leaveKeepsPage = useCallback(() => router.canGoBack(), [router])
  const dictationLeaveHold = useMobileDictationLeaveHold(dictation, leaveKeepsPage)
  const previews = useMobileDictationPreviews(destination, dictation, activeHandle)

  const startDictation = useCallback(() => {
    if (busyElsewhere) {
      // One dictation per phone: the pill for the other one is on screen.
      triggerError()
      return
    }
    if (!dictationCanStart) {
      return
    }
    const needsSetup = dictationNeedsSetupRef.current
    const usesHost = phoneDictation.usesHostRef.current
    if (needsSetup && usesHost) {
      // Explain setup before the OS microphone prompt: mic access cannot help until the host can transcribe.
      setShowDictationSetup(true)
      return
    }
    const routeContext = activeHandle ? { handle: activeHandle } : null
    dictationRouteContextRef.current = routeContext
    const target = destination.captureDestination(showNativeChat, activeHandle)
    route.onStart?.()
    // Only a dictation started into a chat's draft sends itself; a terminal's or a non-chat box's never does.
    autoSend?.arm(
      target?.field === 'chat' && !route.awayDraft ? target.scope : null,
      autoSendDelayMs,
      readAutoSendDelayMs
    )
    // A refused start comes back through this screen's reportFailure while it is shown, or the host's toast.
    void startHost({
      instance,
      sessionKey,
      client,
      setupIfHost: needsSetup && usesHost === null,
      hostId,
      target:
        target?.field === 'chat'
          ? route.awayDraft
            ? { field: 'draft', draft: route.awayDraft }
            : target.scope === null
              ? null
              : { field: 'chat', scope: target.scope, question: target.question }
          : target,
      title: route.title,
      paneKey: route.paneKey,
      href: route.href,
      dictationMode: scope.dictationMode,
      silenceSeconds,
      removeFillerWords,
      dictationTerms,
      worktreeId,
      computerName
    })
  }, [
    autoSend,
    autoSendDelayMs,
    readAutoSendDelayMs,
    computerName,
    hostId,
    activeHandle,
    busyElsewhere,
    client,
    destination.captureDestination,
    dictationCanStart,
    dictationRouteContextRef,
    route.onStart,
    route.awayDraft,
    route.title,
    route.paneKey,
    route.href,
    startHost,
    instance,
    phoneDictation.usesHostRef,
    removeFillerWords,
    dictationTerms,
    silenceSeconds,
    scope.dictationMode,
    sessionKey,
    setShowDictationSetup,
    showNativeChat,
    worktreeId
  ])

  const cancelDictation = useCallback(() => {
    dictationRouteContextRef.current = null
    // Nothing of a cancelled run sends, so it keeps no pending send or listeners.
    autoSend?.withdraw()
    void dictation.cancel()
  }, [autoSend, dictationRouteContextRef, dictation])

  const handleDictationToggle = useCallback(() => {
    if (dictation.isProcessing) {
      // Ignore toggles until finish settles; a tap must not discard what was said.
    } else if (dictation.isStarting || dictation.isRecording) {
      stopDictation()
    } else {
      startDictation()
    }
  }, [dictation, startDictation, stopDictation])

  const handleDictationPressIn = useCallback(() => {
    if (!dictation.isStarting && !dictation.isRecording && !dictation.isProcessing) {
      startDictation()
    }
  }, [dictation, startDictation])

  const handleDictationPressOut = useCallback(() => {
    // Speech is held from the press, so a release while starting finishes once the host answers. The
    // system ends a hold too (a prompt, the shade), so unlike a Stop tap this never shows the user is back.
    if (dictation.isStarting || dictation.isRecording) {
      host.stop()
    }
  }, [dictation, host])

  return {
    dictation,
    dictationAutoSend: autoSend,
    dictationLeaveHold,
    ...previews,
    startDictation,
    cancelDictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    closeDictationSetup
  }
}
