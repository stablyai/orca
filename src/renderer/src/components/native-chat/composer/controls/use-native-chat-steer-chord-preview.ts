import { useEffect, useRef, useState, type RefObject } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  nativeChatSendShortcut,
  type NativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { createNativeChatSteerChordPreviewHook } from '../../../../../../shared/native-chat/input/composer/use-native-chat-steer-chord-preview'

import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'

const useSteerChordPreview = createNativeChatSteerChordPreviewHook({ useEffect, useRef, useState })

/** Desktop's alternate chord: Mod+Enter by default, or Mod+Shift+Enter when Mod+Enter sends. */
export function useNativeChatSteerChordPreview(
  root: RefObject<HTMLElement | null>,
  sendState: {
    alternateSend?: NativeChatFollowUpBehavior
    hasDraft: boolean
    chordSteersHead: boolean
  },
  steerHead: (() => boolean) | undefined,
  send: (intent?: NativeChatComposerSendIntent) => void,
  pickerOpen: boolean,
  sendShortcut?: NativeChatSendShortcut
) {
  const configuredShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const effectiveShortcut = sendShortcut ?? configuredShortcut
  return useSteerChordPreview(
    root,
    sendState,
    steerHead,
    () => send({ alternate: true }),
    pickerOpen,
    isMacPlatform() ? 'Meta' : 'Control',
    effectiveShortcut === 'mod-enter'
  )
}
