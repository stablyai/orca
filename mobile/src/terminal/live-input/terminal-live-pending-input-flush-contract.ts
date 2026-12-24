import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import type { TerminalLiveInputFailure } from './terminal-live-pending-flush-state'
import type { TerminalLiveInputSender } from './terminal-live-input-sender'

export type TerminalLivePendingInputFlushOptions<TTabType extends string> = {
  readonly activeHandleRef: RefObject<string | null>
  readonly activeSessionTabTypeRef: RefObject<TTabType | null>
  readonly framesLivePaste?: (handle: string) => boolean
  readonly onFieldSessionEnded?: (handle: string) => void
  readonly onSendFailure?: (failure: TerminalLiveInputFailure) => void
  readonly liveInputRef: RefObject<TextInputInstance | null>
  readonly sendLiveTerminalInputRef: RefObject<TerminalLiveInputSender>
  readonly setLiveInputCapture: (text: string) => void
}

export type RunTerminalLiveMirrorStep = (
  handle: string,
  fieldText: string,
  commitHeld: boolean,
  composing?: boolean,
  drainingForMessage?: boolean
) => Promise<boolean>

export type TerminalLivePendingInputFlush = {
  readonly applyLiveInputMirror: (
    handle: string,
    fieldText: string,
    composing?: boolean
  ) => Promise<boolean>
  readonly blockLiveInputForMessageSend: (handle: string) => () => void
  readonly clearPendingLiveInputCommit: () => void
  readonly endLiveInputSessionThenSend: TerminalLiveInputSender
  readonly flushPendingLiveInputText: (expectedHandle: string | null) => Promise<boolean>
  readonly heldLiveInputTextRef: RefObject<string>
  readonly liveInputComposingRef: RefObject<boolean | undefined>
  readonly pendingLiveInputHandleRef: RefObject<string | null>
  readonly queueLiveInputControl: TerminalLiveInputSender
  readonly sentLiveInputTextRef: RefObject<string>
  readonly waitForPendingLiveInputFlush: () => Promise<boolean>
}
