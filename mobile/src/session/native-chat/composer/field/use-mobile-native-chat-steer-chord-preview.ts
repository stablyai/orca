import type { RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { NativeChatSendFollowUp } from '../../../../../../src/shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type {
  NativeChatSteerChordHold,
  NativeChatSteerChordPreviewResult
} from '../../../../../../src/shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import type { MobileNativeChatStructuredComposer } from '../commands/mobile-native-chat-structured-composer'
import type { MobileNativeChatSteerHead } from '../menus/use-mobile-native-chat-composer-tray'

export type MobileNativeChatSteerChordPreview = NativeChatSteerChordPreviewResult

export type MobileNativeChatSteerChordPreviewInput = {
  root: RefObject<HostInstance | null>
  value: string
  draftScopeKey: string | null | undefined
  attachmentCount: number
  annotationCount?: number
  structured: MobileNativeChatStructuredComposer | null
  agent: string | null
  snapshot: readonly SessionOptionDescriptor[] | undefined
  followUp: NativeChatSendFollowUp | null
  /** Absent where the empty chord sends no queued card (a host goal). */
  steerHead: MobileNativeChatSteerHead | undefined
  /** An open menu takes Enter. */
  pickerOpen: boolean
  sendAlternate: () => void
}

const NO_HOLD: NativeChatSteerChordHold = {
  spent: () => false,
  spend: () => undefined
}

const NO_PREVIEW: MobileNativeChatSteerChordPreview = {
  preview: null,
  runPreview: () => undefined,
  hold: NO_HOLD
}

// Only the web field submits on Cmd/Ctrl+Enter, so a native build has no chord to preview.
export function useMobileNativeChatSteerChordPreview(
  _input: MobileNativeChatSteerChordPreviewInput
): MobileNativeChatSteerChordPreview {
  return NO_PREVIEW
}
