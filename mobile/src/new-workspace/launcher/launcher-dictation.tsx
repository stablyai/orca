import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react'
import { MobileDictationLiveContext } from '../../dictation/mobile-dictation-live-context'
import { MobileDictationSetupSheet } from '../../dictation/setup/MobileDictationSetupSheet'
import { useMobileDictationLive } from '../../dictation/use-mobile-dictation-live'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useDictationCaptureAvailable } from '../../platform/audio-capture/dictation-capture'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileNativeChatMicProps } from '../../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { MobileNativeChatDictationPreviewContext } from '../../session/native-chat/composer/dictation/mobile-native-chat-dictation-preview-context'
import type { MobileScreenDictationScope } from '../../session/mobile-screen-dictation-scope'
import { useMobileScreenDictation } from '../../session/use-mobile-screen-dictation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { useLauncherDraft } from './use-launcher-draft'

const HOST_NEW_WORKSPACE_ROUTE = '[hostId]/new-workspace'
const noTerminal = async () => false
const nothingPending = async () => true

export type LauncherDictation = ReturnType<typeof useLauncherDictation>

/** The box's mic: the page's one dictation, heard by the paired computer or the phone, into the typed task. */
export function useLauncherDictation(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string | undefined
  awayDraft: ReturnType<typeof useLauncherDraft>['task']
  setPrompt: Dispatch<SetStateAction<string>>
  lockAutoSelection: () => void
  setError: (error: string) => void
}) {
  const { client, setPrompt, lockAutoSelection, setError } = args
  const hostId = args.hostId ?? ''
  const { awayDraft } = args
  const draftScope = `new-workspace:${awayDraft.key}`
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const [setupShown, setSetupShown] = useState(false)
  const [dictationMode, setDictationMode] = useState<string | undefined>('toggle')
  const captureAvailable = useDictationCaptureAvailable()
  const [enabled, setEnabled] = useState(true)
  const activeHandleRef = useRef<string | null>(null)
  const dictationRouteContextRef: MobileScreenDictationScope['dictationRouteContextRef'] =
    useRef(null)
  const showNativeChatRef = useRef(true)
  const screen = useMobileScreenDictation(
    {
      hostId,
      worktreeId: '',
      client,
      connState: args.connState,
      activeHandle: null,
      activeHandleRef,
      showDictationSetup: setupShown,
      setShowDictationSetup: setSetupShown,
      dictationRouteContextRef,
      flushPendingLiveInputBeforeExternalSend: nothingPending,
      canSend: false,
      showToast: (toast) => setError(typeof toast === 'string' ? toast : toast.message),
      router,
      dictationMode,
      setDictationMode,
      setDictationEnabled: setEnabled
    },
    {
      showNativeChat: true,
      showNativeChatRef,
      chatComposerScopeKey: draftScope,
      setChatComposerText: setPrompt
    },
    noTerminal,
    {
      key: JSON.stringify(['new-workspace', awayDraft.key]),
      name: HOST_NEW_WORKSPACE_ROUTE,
      title: t('newWorkspace.launcher.newWorkspace', 'New workspace'),
      paneKey: undefined,
      href: `/h/${encodeURIComponent(hostId)}/new-workspace`,
      onStart: lockAutoSelection,
      awayDraft,
      conversation: draftScope
    }
  )
  const { isStarting, isRecording, isProcessing, failure } = screen.dictation
  const recording = isStarting || isRecording
  // Closing would drop what was said, so a leave stops and keeps the words instead.
  const { handleDictationPressOut: stop } = screen
  useBackClaim(
    recording
      ? () => {
          stop()
          return true
        }
      : null
  )
  const insert = useCallback(
    (change: (draft: string) => string) => {
      lockAutoSelection()
      setPrompt(change)
    },
    [lockAutoSelection, setPrompt]
  )
  const mic: MobileNativeChatMicProps = {
    onMicPress:
      (enabled && captureAvailable) || recording ? screen.handleDictationToggle : undefined,
    micActive: recording,
    micStarting: isStarting,
    micProcessing: isProcessing,
    dictationMode,
    onMicPressIn: screen.handleDictationPressIn,
    onMicPressOut: stop
  }
  return {
    draftScope,
    insert,
    mic,
    /** Listening, or its words are still on their way. */
    busy: recording || isProcessing,
    failed: failure !== null,
    stop,
    live: useMobileDictationLive(
      screen.dictation,
      screen.cancelDictation,
      hostId,
      screen.dictationAutoSend
    ),
    preview: screen.chatDictationPreview,
    setup: { shown: setupShown, close: screen.closeDictationSetup }
  }
}

/** What the mic, its meter and the words heard so far read, and the setup sheet a first tap may need. */
export function LauncherDictationScope({
  dictation,
  client,
  children
}: {
  dictation: LauncherDictation
  client: RpcClient | null
  children: ReactNode
}) {
  return (
    <MobileDictationLiveContext.Provider value={dictation.live}>
      <MobileNativeChatDictationPreviewContext.Provider value={dictation.preview}>
        {children}
      </MobileNativeChatDictationPreviewContext.Provider>
      <MobileDictationSetupSheet
        visible={dictation.setup.shown}
        client={client}
        onClose={dictation.setup.close}
        onReady={dictation.setup.close}
      />
    </MobileDictationLiveContext.Provider>
  )
}
