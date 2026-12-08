import { useEffect, useState, type RefObject } from 'react'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { createNativeChatSteerChordPreviewHook } from '../../../../../../shared/native-chat/input/composer/use-native-chat-steer-chord-preview'

import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import { nativeChatAlternateChordAvailable } from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { useNativeChatComposerSendShortcut } from '../editor/use-native-chat-composer-send-shortcut'

const useSteerChordPreview = createNativeChatSteerChordPreviewHook({ useEffect, useState })

/** Desktop's chord: Cmd+Enter on a Mac, Ctrl+Enter elsewhere. */
export function useNativeChatSteerChordPreview(
  root: RefObject<HTMLElement | null>,
  sendState: {
    alternateSend?: NativeChatFollowUpBehavior
    hasDraft: boolean
    chordSteersHead: boolean
  },
  steerHead: (() => boolean) | undefined,
  send: (intent?: NativeChatComposerSendIntent) => void,
  pickerOpen: boolean
) {
  const sendShortcut = useNativeChatComposerSendShortcut()
  // Where the send key took this chord, holding it would preview the send itself.
  const previewable = nativeChatAlternateChordAvailable(sendShortcut)
  return useSteerChordPreview(
    root,
    previewable ? sendState : { ...sendState, alternateSend: undefined, chordSteersHead: false },
    steerHead,
    () => send({ alternate: true }),
    pickerOpen,
    isMacPlatform() ? 'Meta' : 'Control'
  )
}
