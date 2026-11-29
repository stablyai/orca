import { ClipboardX } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { OSC52_CLIPBOARD_SETTING_ID } from './osc52-clipboard-setting-anchor'
import { translate } from '@/i18n/i18n'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { readTerminalClipboardWriteFailureReason } from '../../../../../shared/clipboard/terminal-clipboard-write-failure'
import type {
  Osc52ClipboardWriteDispatch,
  Osc52ClipboardWriteOutcomeHooks
} from '../../../../../shared/terminal/clipboard/osc52-clipboard'
import {
  INITIAL_OSC52_CLIPBOARD_NOTE_STATE,
  osc52NoteClosed,
  osc52RetryClicked,
  osc52RetrySettled,
  osc52WriteDispatched,
  osc52WriteFailed,
  osc52WriteSucceeded,
  type Osc52ClipboardNote,
  type Osc52ClipboardNoteKind
} from './osc52-clipboard-note-state'

let hasShownOsc52ClipboardBlockedToast = false

export function showOsc52ClipboardBlockedToast(): void {
  if (hasShownOsc52ClipboardBlockedToast) {
    return
  }

  toast.info(
    translate(
      'auto.components.terminal.pane.osc52.clipboard.blocked.toast.89eaa3e80b',
      'Terminal clipboard write blocked'
    ),
    {
      description: translate(
        'auto.components.terminal.pane.osc52.clipboard.blocked.toast.7cf51f74fd',
        'Enable TUI clipboard writes in Terminal settings to copy from SSH, Zellij, tmux, Neovim, fzf, or Grok.'
      ),
      duration: 12_000,
      action: {
        label: translate(
          'auto.components.terminal.pane.osc52.clipboard.blocked.toast.97c98f1afe',
          'Open Setting'
        ),
        onClick: () => {
          const store = useAppStore.getState()
          // Open the exact setting named by the remote-copy failure.
          store.setSettingsSearchQuery('')
          store.openSettingsTarget({
            pane: 'terminal',
            repoId: null,
            sectionId: OSC52_CLIPBOARD_SETTING_ID
          })
          store.openSettingsPage()
        }
      }
    }
  )
  // Latch after successful display so a throw cannot spend the session’s only notice.
  hasShownOsc52ClipboardBlockedToast = true
}

// One id for every copy note (B, B′, C and the web prompt), so a newer note replaces the visible one.
const OSC52_CLIPBOARD_NOTE_TOAST_ID = 'terminal-clipboard-copy'

let noteState = INITIAL_OSC52_CLIPBOARD_NOTE_STATE

function currentWriteSeq(): number {
  return window.api.ui.getClipboardWriteSequence()
}

export type Osc52ClipboardNoteView = {
  kind: Osc52ClipboardNoteKind
  /** Absent for C, which has no action. */
  onRetry?: (event: { preventDefault: () => void }) => void
  onClosed?: () => void
  forceSelectModifier: string
  copyShortcut: string | null
  /** Fixtures hold the note open for screenshots. */
  duration?: number
}

export function osc52ForceSelectModifierLabel(): string {
  // Matches xterm's force-selection rule with Orca's macOptionClickForcesSelection.
  return navigator.userAgent.includes('Mac') ? '⌥' : 'Shift'
}

function noteCopy(view: Osc52ClipboardNoteView): { title: string; description: string } {
  if (view.kind === 'unconfirmed') {
    return {
      title: translate(
        'auto.components.terminal.pane.osc52.clipboard.failed.toast.unconfirmedTitle',
        'Your copy may not have gone through'
      ),
      description: translate(
        'auto.components.terminal.pane.osc52.clipboard.failed.toast.unconfirmedDescription',
        'Paste to check, or copy it again.'
      )
    }
  }
  if (view.kind === 'retryFailed') {
    const title = translate(
      'auto.components.terminal.pane.osc52.clipboard.failed.toast.retryFailedTitle',
      "Still couldn't copy"
    )
    return {
      title,
      description: view.copyShortcut
        ? translate(
            'auto.components.terminal.pane.osc52.clipboard.failed.toast.retryFailedDescription',
            'Hold {{modifier}} to select the text, then press {{shortcut}}.',
            { modifier: view.forceSelectModifier, shortcut: view.copyShortcut }
          )
        : translate(
            'auto.components.terminal.pane.osc52.clipboard.failed.toast.retryFailedUnboundDescription',
            'Hold {{modifier}} to select the text, then copy it.',
            { modifier: view.forceSelectModifier }
          )
    }
  }
  if (view.kind === 'web') {
    return {
      title: translate(
        'auto.components.terminal.pane.osc52.clipboard.failed.toast.de286dcfe1',
        'Terminal copy needs a click'
      ),
      description: translate(
        'auto.components.terminal.pane.osc52.clipboard.failed.toast.84c938ffa2',
        'The browser blocked a copy from the terminal app. Click Copy to put the text on your clipboard.'
      )
    }
  }
  return {
    title: translate(
      'auto.components.terminal.pane.osc52.clipboard.failed.toast.failedTitle',
      "Couldn't copy to your clipboard"
    ),
    description: translate(
      'auto.components.terminal.pane.osc52.clipboard.failed.toast.failedDescription',
      "The terminal app tried to copy text, but it didn't go through."
    )
  }
}

/** Presentational: shows one note under the shared id. */
export function showOsc52ClipboardNoteView(view: Osc52ClipboardNoteView): void {
  const { title, description } = noteCopy(view)
  const actionLabel =
    view.kind === 'web'
      ? translate('auto.components.terminal.pane.osc52.clipboard.failed.toast.a73165c6c5', 'Copy')
      : translate(
          'auto.components.terminal.pane.osc52.clipboard.failed.toast.copyAgain',
          'Copy again'
        )
  toast(title, {
    id: OSC52_CLIPBOARD_NOTE_TOAST_ID,
    description,
    icon: <ClipboardX className="size-4" />,
    duration:
      view.duration ??
      (view.kind === 'web' ? 30_000 : view.kind === 'retryFailed' ? 12_000 : 8_000),
    action: view.onRetry ? { label: actionLabel, onClick: view.onRetry } : undefined,
    onDismiss: view.onClosed,
    onAutoClose: view.onClosed
  })
}

function showNote(
  note: Osc52ClipboardNote,
  writeClipboardText: (text: string) => Promise<void>
): void {
  const onClosed = (): void => {
    noteState = osc52NoteClosed(noteState, note.serial)
  }
  showOsc52ClipboardNoteView({
    kind: note.kind,
    forceSelectModifier: osc52ForceSelectModifierLabel(),
    copyShortcut: formatOptionalPrimaryShortcutLabel(
      'terminal.copySelection',
      useAppStore.getState().keybindings
    ),
    onClosed,
    onRetry:
      note.kind === 'retryFailed'
        ? undefined
        : (event) => {
            const clicked = osc52RetryClicked(noteState, note.serial, currentWriteSeq())
            noteState = clicked.state
            if (clicked.decision === 'ignore') {
              // Stale or repeated click: leave whatever is on screen alone.
              event.preventDefault()
              return
            }
            if (clicked.decision === 'close') {
              return
            }
            const settle = (ok: boolean): void => {
              const settled = osc52RetrySettled(noteState, note.serial, {
                ok,
                writeSeq: currentWriteSeq()
              })
              noteState = settled.state
              if (settled.show) {
                showNote(settled.show, writeClipboardText)
              }
            }
            try {
              void writeClipboardText(note.text).then(
                () => settle(true),
                () => settle(false)
              )
            } catch {
              settle(false)
            }
          }
  })
}

/** Desktop shows a note only for a copy the user just made; web always offers the click it needs. */
export function trackOsc52ClipboardWrite(
  write: Osc52ClipboardWriteDispatch,
  options: { isWeb: boolean; writeClipboardText: (text: string) => Promise<void> }
): Osc52ClipboardWriteOutcomeHooks {
  const dispatched = osc52WriteDispatched(noteState, write.userInitiated)
  noteState = dispatched.state
  const { ticket } = dispatched
  return {
    onSucceeded: () => {
      const succeeded = osc52WriteSucceeded(noteState, ticket, currentWriteSeq())
      noteState = succeeded.state
      if (succeeded.dismissSerial !== null) {
        toast.dismiss(OSC52_CLIPBOARD_NOTE_TOAST_ID)
      }
    },
    onFailed: (error) => {
      const failed = osc52WriteFailed(noteState, {
        ticket,
        text: write.text,
        reason: readTerminalClipboardWriteFailureReason(error),
        userInitiated: write.userInitiated,
        isWeb: options.isWeb,
        writeSeq: currentWriteSeq()
      })
      noteState = failed.state
      if (failed.show) {
        showNote(failed.show, options.writeClipboardText)
      }
    }
  }
}
