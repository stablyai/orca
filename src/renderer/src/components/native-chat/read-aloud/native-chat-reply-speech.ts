import { useContext, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { create } from 'zustand'
import { translate } from '@/i18n/i18n'
import { isDictationUnderway } from '@/components/dictation/dictation-session-machine'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { ReadAloudVoice } from '#shared/speech/speech-types'
import { NativeChatViewTabContext } from '../pane/ownership/native-chat-view-memory'
import { createPcmStreamPlayer } from './pcm-stream-player'
import { spokenReply } from './spoken-reply'

type ReplyChat = {
  tabId: string | undefined
  isOpen: (state: AppState) => boolean
}

type ReplySpeech = {
  messageId: string
  tabId: string | undefined
  phase: 'preparing' | 'speaking'
  stop: () => void
}

/** The one reply being read aloud in this window. It outlives its row, which unmounts on scroll. */
export const useNativeChatReplySpeech = create<{
  reading: ReplySpeech | null
  /** Learned on the first press: no engine build runs on this computer. */
  unavailable: boolean
}>(() => ({ reading: null, unavailable: false }))

let otherWindows: BroadcastChannel | undefined

function silenceOtherWindows(): void {
  if (!otherWindows) {
    otherWindows = new BroadcastChannel('orca-read-aloud')
    otherWindows.addEventListener('message', () => {
      useNativeChatReplySpeech.getState().reading?.stop()
    })
  }
  otherWindows.postMessage(null)
}

/** /clear and a rewind take the reply being read, and its Stop button, out of the chat. */
export function useStopReadingOnTranscriptReset(resetCount: number): void {
  const tabId = useContext(NativeChatViewTabContext)?.tabId
  // One surface shows many tabs and keeps its count, so only a change is a reset.
  const seenCount = useRef(resetCount)
  useEffect(() => {
    if (seenCount.current === resetCount) {
      return
    }
    seenCount.current = resetCount
    const { reading } = useNativeChatReplySpeech.getState()
    if (reading?.tabId === tabId) {
      reading?.stop()
    }
  }, [resetCount, tabId])
}

export async function toggleNativeChatReplySpeech(
  messageId: string,
  markdown: string,
  { tabId, isOpen }: ReplyChat
): Promise<void> {
  const previous = useNativeChatReplySpeech.getState().reading
  previous?.stop()
  const speech = window.api.speech
  if (previous?.messageId === messageId || !speech.readAloud || !speech.getReadAloudVoices) {
    return
  }
  // An open microphone would hear the voice.
  const isDictating = (): boolean => isDictationUnderway(useAppStore.getState().dictationState)
  if (isDictating()) {
    toast.message(
      translate(
        'components.native-chat.readAloud.dictating',
        'Finish dictating to hear a reply read aloud.'
      )
    )
    return
  }
  const reply = spokenReply(markdown)
  if (!reply) {
    toast.message(
      translate(
        'components.native-chat.readAloud.nothingToRead',
        'This reply has no English text to read aloud.'
      )
    )
    return
  }

  silenceOtherWindows()
  const player = createPcmStreamPlayer()
  let stopped = false
  let generating = false
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    unsubscribe()
    player.close()
    if (generating) {
      void speech.stopReadAloud?.()
    }
    useNativeChatReplySpeech.setState({ reading: null })
  }
  const unsubscribe = subscribeAppStoreKeys(
    ['dictationState', 'unifiedTabsByWorktree', 'tabsByWorktree'],
    () => {
      if (isDictating() || !isOpen(useAppStore.getState())) {
        stop()
      }
    }
  )
  const reading = { messageId, tabId, stop }
  useNativeChatReplySpeech.setState({ reading: { ...reading, phase: 'preparing' } })
  try {
    const voices = await speech.getReadAloudVoices()
    if (stopped) {
      return
    }
    const voice = voices.find(({ language }) => language === reply.language)
    if (voice && voice.status !== 'ready') {
      void downloadVoice(voice)
      return
    }
    // Without a voice on offer, the reading below fails with the reason.
    useNativeChatReplySpeech.setState({ unavailable: !voice })
    generating = true
    const finished = await speech.readAloud(reply.language, reply.text, (samples) => {
      if (stopped) {
        return
      }
      player.push(samples)
      if (useNativeChatReplySpeech.getState().reading?.phase === 'preparing') {
        useNativeChatReplySpeech.setState({ reading: { ...reading, phase: 'speaking' } })
      }
    })
    generating = false
    if (finished) {
      await player.drained()
    }
  } catch (error) {
    if (!stopped) {
      toast.error(
        translate('components.native-chat.readAloud.failed', "Couldn't read this reply aloud"),
        { description: readIpcErrorMessage(error) }
      )
    }
  } finally {
    stop()
  }
}

const downloading = new Set<string>()

/** The first use downloads the voice, as the microphone does; the reply waits for another press. */
async function downloadVoice({ id, status, progress, sizeBytes }: ReadAloudVoice): Promise<void> {
  if (downloading.has(id)) {
    return
  }
  const speech = window.api.speech
  const total = Math.round(sizeBytes / 1_000_000)
  const progressText = (done = 0): string =>
    translate(
      'components.native-chat.readAloud.downloading',
      'Downloading the voice, {{done}} of {{total}} MB',
      { done: Math.round(done * total), total }
    )
  if (status === 'downloading') {
    // Started from Settings or another window, which owns its Cancel.
    toast.message(progressText(progress))
    return
  }
  const show = (done?: number): void => {
    toast.loading(progressText(done), {
      id,
      description: undefined,
      action: {
        label: translate('common.cancel', 'Cancel'),
        onClick: (event) => {
          event.preventDefault()
          void speech.cancelDownload(id)
        }
      }
    })
  }
  const unsubscribe = speech.onDownloadProgress((event) => {
    if (event.modelId === id && event.progress >= 0) {
      show(event.progress)
    }
  })
  downloading.add(id)
  show()
  try {
    await speech.downloadModel(id)
    const voices = await speech.getReadAloudVoices?.()
    if (voices?.some((voice) => voice.id === id && voice.status === 'ready')) {
      toast.success(
        translate(
          'components.native-chat.readAloud.ready',
          'The voice is ready. Press Read aloud to listen.'
        ),
        { id, description: undefined, action: undefined }
      )
    } else {
      toast.dismiss(id)
    }
  } catch (error) {
    toast.error(
      translate('auto.components.settings.VoicePane.cfde55c7b0', 'Failed to download model.'),
      { id, action: undefined, description: readIpcErrorMessage(error) }
    )
  } finally {
    downloading.delete(id)
    unsubscribe()
  }
}
