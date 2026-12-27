import type { ReactNode } from 'react'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import type { TransientToastAction } from '../components/feedback/toast-content'
import {
  MobileDictationLiveContext,
  type MobileDictationLive
} from '../dictation/mobile-dictation-live-context'
import type { MobileNativeChatDictationPreview } from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatDictationPreviewContext } from '../session/native-chat/composer/dictation/mobile-native-chat-dictation-preview-context'
import type { MobileNativeChatMicProps } from '../session/native-chat/composer/dictation/MobileNativeChatComposerMic'
import { BotItemCommentMicContext } from './items/bot-item-comment-mic'

export type GroupItemsDictation = {
  live: MobileDictationLive
  preview: MobileNativeChatDictationPreview | null
  itemMic: MobileNativeChatMicProps
  itemsSetupSheet: ReactNode
  toast: string | null
  toastAction: TransientToastAction | null
}

/** Provides the group room's dictation contexts and setup sheet inside its Items drawer modal host. */
export function GroupItemsDictationHost({
  dictation,
  children
}: {
  dictation: GroupItemsDictation | undefined
  children: ReactNode
}) {
  if (!dictation) {
    return <BottomDrawerModalHost>{children}</BottomDrawerModalHost>
  }
  return (
    <BottomDrawerModalHost>
      <MobileDictationLiveContext.Provider value={dictation.live}>
        <MobileNativeChatDictationPreviewContext.Provider value={dictation.preview}>
          <BotItemCommentMicContext.Provider value={dictation.itemMic}>
            {children}
            {dictation.itemsSetupSheet}
          </BotItemCommentMicContext.Provider>
        </MobileNativeChatDictationPreviewContext.Provider>
      </MobileDictationLiveContext.Provider>
    </BottomDrawerModalHost>
  )
}
