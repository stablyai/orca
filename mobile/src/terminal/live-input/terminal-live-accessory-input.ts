import type { CustomKey } from '../key-input/terminal-custom-keys'
import type { TerminalLiveAccessoryLocalEdit } from './terminal-live-text-commit'

export type TerminalLiveAccessoryInput = {
  readonly bytes: string
  readonly localEdit?: TerminalLiveAccessoryLocalEdit
  /** See TerminalInputEnqueueOptions. */
  readonly requireInteractivePrompt?: string
  /** Literal text shortcuts bypass mode-dependent key re-encoding and modified-Enter line-end detection. */
  readonly verbatim?: boolean
}

type TerminalLiveAccessoryKey = {
  readonly bytes: string
  readonly id: string
}

export function createTerminalLiveAccessoryInput(
  key: TerminalLiveAccessoryKey
): TerminalLiveAccessoryInput {
  if (key.id === 'backspace' || key.id === 'delete') {
    return { bytes: key.bytes, localEdit: key.id }
  }

  return { bytes: key.bytes }
}

export function createTerminalLiveCustomKeyInput(
  key: Pick<CustomKey, 'bytes' | 'kind'>
): TerminalLiveAccessoryInput {
  return key.kind === 'text' ? { bytes: key.bytes, verbatim: true } : { bytes: key.bytes }
}
