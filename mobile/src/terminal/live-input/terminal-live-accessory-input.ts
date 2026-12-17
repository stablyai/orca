import type { CustomKey } from '../key-input/terminal-custom-keys'
import type { TerminalLiveAccessoryLocalEdit } from './terminal-live-text-commit'

export type TerminalLiveAccessoryInput = {
  readonly bytes: string
  readonly localEdit?: TerminalLiveAccessoryLocalEdit
  // Auth-unlocked secret: never show it in predictive echo.
  readonly secret?: boolean
  readonly secretKey?: CustomKey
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

export function createCustomKeyInput(key: CustomKey): TerminalLiveAccessoryInput {
  return key.secret ? { bytes: '', secretKey: key } : { bytes: key.bytes }
}
