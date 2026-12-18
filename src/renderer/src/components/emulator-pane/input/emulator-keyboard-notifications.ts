import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { EmulatorKeyboardPasteResult } from './emulator-keyboard-paste'

export function showSharedSimulatorTextUnavailable(): void {
  toast.error(
    translate(
      'emulator.sharedSimulator.textUnavailable',
      'Shared simulators support individual keys only. Paste and composed text are unavailable.'
    ),
    { id: 'shared-simulator-text' }
  )
}

export function showEmulatorKeyboardPasteResult(result: EmulatorKeyboardPasteResult): void {
  if (result.status !== 'rejected' || result.reason === 'empty') {
    return
  }

  if (result.reason === 'too-large') {
    toast.error(
      translate(
        'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTooLarge',
        'Paste is too large for emulator keyboard input.'
      )
    )
    return
  }

  toast.error(
    translate(
      'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTargetUnavailable',
      'Emulator keyboard paste failed because the device is not ready.'
    )
  )
}
