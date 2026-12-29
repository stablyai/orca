import type { TerminalPasteExecutionReason } from './terminal-paste-model'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function formatClipboardImagePasteError(error: unknown): string {
  const detail = readIpcErrorDetail(error) ?? String(error)
  return translate(
    'auto.components.terminal.pane.pasteErrors.imagePasteFailed',
    'Image paste failed: {{detail}}',
    { detail }
  )
}

export function formatTerminalPasteExecutionError(
  reason: TerminalPasteExecutionReason | undefined
): string {
  if (reason === 'payload-too-large') {
    return translate(
      'auto.components.terminal.pane.pasteErrors.payloadTooLarge',
      'Paste failed: clipboard text is too large for a safe terminal paste.'
    )
  }
  if (reason === 'stale-target') {
    return translate(
      'auto.components.terminal.pane.pasteErrors.staleTarget',
      'Paste cancelled: terminal focus changed before paste started.'
    )
  }
  if (reason === 'target-disconnected') {
    return translate(
      'auto.components.terminal.pane.pasteErrors.targetDisconnected',
      'Paste cancelled: terminal disconnected before paste completed.'
    )
  }
  if (reason === 'pty-writer-unavailable') {
    return translate(
      'auto.components.terminal.pane.pasteErrors.ptyWriterUnavailable',
      'Paste failed: terminal is not ready for large paste.'
    )
  }
  if (reason === 'operation-timeout') {
    return translate(
      'auto.components.terminal.pane.pasteErrors.operationTimeout',
      'Paste cancelled: terminal did not accept paste before the safety timeout.'
    )
  }
  return translate('components.native-chat.composer.pasteFailed', 'Paste failed.')
}
