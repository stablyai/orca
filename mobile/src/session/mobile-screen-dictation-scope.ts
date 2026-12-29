import type { MobileSessionGroups } from './mobile-session-groups'
import type { useMobileNativeChatController } from './native-chat/use-mobile-native-chat-controller'

// The fields a screen's dictation reads; a group room has no terminal, so its terminal fields stay empty.
export type MobileScreenDictationScope = Pick<
  MobileSessionGroups['route'],
  'hostId' | 'worktreeId' | 'router'
> &
  Pick<MobileSessionGroups['connection'], 'client' | 'connState'> &
  Pick<MobileSessionGroups['tabState'], 'activeHandle'> &
  Pick<MobileSessionGroups['selection'], 'activeHandleRef'> &
  Pick<
    MobileSessionGroups['liveInput'],
    'dictationRouteContextRef' | 'flushPendingLiveInputBeforeExternalSend' | 'canSend'
  > &
  Pick<MobileSessionGroups['feedback'], 'showToast'> &
  Pick<
    MobileSessionGroups['dictationSettings'],
    | 'showDictationSetup'
    | 'setShowDictationSetup'
    | 'dictationMode'
    | 'setDictationMode'
    | 'setDictationEnabled'
  >

// The screen the dictation belongs to: the key its copies share, its stack route, and the title and link the pill reopens.
export type MobileDictationScreenRoute = {
  readonly key: string
  readonly name: string
  readonly title: string
  readonly paneKey: string | undefined
  readonly href: string
  readonly onStart?: () => void
  // A screen whose box is no chat: the draft its words go to once it closed.
  readonly awayDraft?: { readonly key: string; readonly field: string }
  /** What the chat in front sends to; a change withdraws a pending auto-send so it never lands elsewhere. */
  readonly conversation: string
  /** Only a session's chats have a Send for dictation to press; other screens keep no auto-send state or listeners. */
  readonly sendsWhenDictationEnds?: true
}

export type MobileDictationChat = Pick<
  ReturnType<typeof useMobileNativeChatController>,
  'showNativeChat' | 'showNativeChatRef' | 'chatComposerScopeKey' | 'setChatComposerText'
>
