import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { nativeChatNotesCloseBlockedText } from './native-chat-notes-reasons'
import { NATIVE_CHAT_NOTES_ERROR_ID } from './NativeChatMediaNotesPanel'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { showNativeChatNotesNotice } from './native-chat-notes-notice'
import { useNativeChatNotesClosePromptTurnedDown } from './use-native-chat-notes-close-prompt'
import {
  copyNativeChatNotesIfUnchanged,
  nativeChatNotesCopiedText,
  useNativeChatNotesSnapshot
} from './native-chat-notes-copy'
import type { NativeChatMediaViewerProps } from './native-chat-media-viewer-props'
import type { NativeChatMediaNote } from './native-chat-media-notes'
import type {
  NativeChatNotesStatus,
  useNativeChatNotesEditor
} from './use-native-chat-notes-editor'
import { observeNativeChatPrimaryComposerIn } from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import {
  attachNativeChatNotes,
  nativeChatNotesCloseErrorText,
  nativeChatNotesDestinationStatus,
  nativeChatNotesPrimaryDestination,
  type NativeChatMediaLoaded,
  type NativeChatNotesDestination
} from './native-chat-notes-handoff'

type Editor = ReturnType<typeof useNativeChatNotesEditor>

/** The chat `opener` is in, or its own message box where that stands outside a chat (an item's comment). */
function notesRootOf(opener: Element | null): HTMLElement | null {
  return (
    opener?.closest<HTMLElement>('[data-native-chat-root]') ??
    opener?.closest<HTMLElement>('[data-native-chat-composer-scope]') ??
    null
  )
}

/** Resolves the registered primary message box in `root`, verifying it still belongs to `scopeKey`
 *  (if already locked). Supports a structured dock temporarily unmounting and recreating its primary
 *  composer for the same draft, while refusing any other draft or chat. */
function resolvePrimaryForScope(
  root: HTMLElement | null,
  lockedScopeKey: string | null
): NativeChatNotesDestination | null {
  if (!root || !root.isConnected) {
    return null
  }
  const primary = nativeChatNotesPrimaryDestination(root)
  if (!primary) {
    return null
  }
  if (lockedScopeKey !== null && primary.scopeKey !== lockedScopeKey) {
    return null
  }
  return primary
}

/** Getting a viewer's notes to its chat: Close puts a marked copy and the numbered notes text into
 *  the message box, to send from there. The notes live only in the viewer until then; when they
 *  can't go to the message box now, Close says why and offers Discard. */
export function useNativeChatNotesDelivery({
  opener,
  videoTab,
  loaded,
  editor,
  title,
  onOpenChange,
  showPanel,
  onRestored
}: {
  videoTab?: NativeChatMediaViewerProps['videoTab']
  opener: React.RefObject<Element | null>
  loaded: NativeChatMediaLoaded | null
  editor: Editor
  title: string
  onOpenChange: (open: boolean) => void
  /** Brings the notes panel back, for a question the user must answer there. */
  showPanel: () => void
  /** Notes need the user again (a hand-off failed): resume annotating. */
  onRestored: () => void
}) {
  const t = useTranslate()
  const notes = useNativeChatNotesSnapshot(editor)
  // A refresh or rename can remount the tab without going through Close.
  useLayoutEffect(() => videoTab?.onDraft(notes), [videoTab, notes])
  // One hand-off at a time: Esc or × while Close is still preparing must not start a second one.
  const busyRef = useRef(false)
  // One remembered chat root + original draft scope for the viewer's whole lifetime: captured from
  // the chat's primary message box at open (or the first primary box that mounts in this chat root
  // if none was mounted yet). Never a temporary queued-edit box, and never switched to another draft.
  const chatRootRef = useRef<HTMLElement | null>(null)
  const scopeKeyRef = useRef<string | null>(null)
  const unsubscribeObserverRef = useRef<(() => void) | null>(null)
  // Closed through Close or Discard: nothing left to keep, and no retained Close callback may run.
  const settled = useRef(false)
  // Where the user goes once the viewer has closed: Open in editor closes through Close first.
  const afterClose = useRef<(() => void) | null>(null)
  const closeViewer = useCallback((): void => {
    settled.current = true
    onOpenChange(false)
    const then = afterClose.current
    afterClose.current = null
    then?.()
  }, [onOpenChange])
  // Discard while a second Close is still adding the notes would leave two outcomes: it waits.
  const discard = useCallback((): void => {
    if (!busyRef.current && !settled.current) {
      closeViewer()
    }
  }, [closeViewer])
  const stopObservingPrimary = (): void => {
    unsubscribeObserverRef.current?.()
    unsubscribeObserverRef.current = null
  }
  const resolveDestination = (): NativeChatNotesDestination | null => {
    const root = notesRootOf(opener.current) ?? chatRootRef.current
    if (root) {
      chatRootRef.current = root
    }
    const destination = resolvePrimaryForScope(chatRootRef.current, scopeKeyRef.current)
    if (destination && scopeKeyRef.current === null) {
      scopeKeyRef.current = destination.scopeKey
      stopObservingPrimary()
    }
    return destination
  }
  // A viewer can go without closing: its message row unmounts (scrolled out of a long chat, or
  // replaced as output arrives), or something closes it past the guard. Its added notes then go to
  // the chat's message box as Close would put them, or the box says they couldn't. A note still
  // being typed goes with them: nothing the user wrote is dropped without a word.
  const snapshot = { notes, loaded, title, status: editor.status }
  const latest = useRef(snapshot)
  useLayoutEffect(() => {
    latest.current = snapshot
    if (videoTab || scopeKeyRef.current !== null) {
      stopObservingPrimary()
      return
    }
    const root = notesRootOf(opener.current) ?? chatRootRef.current
    if (!root) {
      return
    }
    if (chatRootRef.current !== root) {
      stopObservingPrimary()
      chatRootRef.current = root
    }
    const found = nativeChatNotesPrimaryDestination(root)
    if (found) {
      scopeKeyRef.current = found.scopeKey
      stopObservingPrimary()
      return
    }
    // If the primary box mounts independently with no viewer re-render, capture its scope once so
    // eviction still hands off or reports the loss in that draft.
    if (!unsubscribeObserverRef.current) {
      unsubscribeObserverRef.current = observeNativeChatPrimaryComposerIn(root, () => {
        if (scopeKeyRef.current === null) {
          const appeared = nativeChatNotesPrimaryDestination(root)
          if (appeared) {
            scopeKeyRef.current = appeared.scopeKey
            stopObservingPrimary()
          }
        }
      })
    }
  })
  // Set once the viewer is gone, so a hand-off still in flight reports in the message box instead.
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      stopObservingPrimary()
      if (!settled.current && !busyRef.current && latest.current.notes.length > 0) {
        const root = chatRootRef.current
        const found = resolvePrimaryForScope(root, scopeKeyRef.current)
        const scopeKey = scopeKeyRef.current ?? found?.scopeKey ?? null
        void handOffFromGoneViewer(latest.current, scopeKey, found, translate)
      }
    }
  }, [])
  const showError = useCallback(
    (message: string, discard?: () => void): void => {
      const line = (text: string): NativeChatNotesStatus => ({
        kind: 'error',
        message: text,
        ...(discard ? { discard, copy } : {})
      })
      // Wherever Discard is offered, Copy notes is too: their text leaves with the user.
      const copy = (): void =>
        copyNativeChatNotesIfUnchanged(
          () => latest.current,
          (copied) => editor.setStatus(line(nativeChatNotesCopiedText(translate, copied)))
        )
      editor.setStatus(line(message))
      // The failure is shown where the notes are: back to annotating, the panel open, the error focused.
      onRestored()
      showPanel()
      requestAnimationFrame(() => document.getElementById(NATIVE_CHAT_NOTES_ERROR_ID)?.focus())
    },
    [editor, onRestored, showPanel]
  )
  const handOff = async (destination: NativeChatNotesDestination): Promise<boolean> => {
    if (!loaded || notes.length === 0 || busyRef.current || settled.current || gone.current) {
      return false
    }
    busyRef.current = true
    // The image is drawn from these notes: no change to them until it is handed off or fails.
    editor.setLocked(true)
    let handed = false
    try {
      await attachNativeChatNotes({
        destination,
        mediaName: title,
        notes,
        frame: loaded.frame,
        hold: loaded.hold
      })
      handed = true
    } catch (error) {
      console.error('[native-chat] notes hand-off failed', error)
      if (gone.current) {
        // The viewer went while the hand-off ran: nothing is left here to show the failure in.
        showGoneNotAdded(destination.scopeKey, title, t)
      } else {
        // Closing never keeps the user here: Discard closes without these notes.
        showError(nativeChatNotesCloseErrorText(t, error), discard)
      }
    }
    busyRef.current = false
    editor.setLocked(false)
    if (handed && !gone.current && notes[0]?.time !== undefined && !afterClose.current) {
      toast.success(t('components.native-chat.notes.savedToDraft', 'Video notes saved to draft'))
    }
    return handed
  }

  // A Close turned down at its question (Keep editing) drops where it was going after, so a later
  // Discard closes without opening the editor.
  useNativeChatNotesClosePromptTurnedDown(editor, () => {
    if (!busyRef.current) {
      afterClose.current = null
    }
  })

  /** Close as the user asked it: × and Esc go nowhere after, Open in editor goes to the editor.
   *  Asked while notes are being handed off, Open in editor runs once that hand-off closes the
   *  viewer, and a × or Esc meanwhile doesn't cancel it. If the hand-off fails the viewer stays
   *  with the error, and Discard still goes to the editor. */
  const close = (then: (() => void) | null = null): Promise<void> => {
    if (!settled.current && !gone.current && (then || !busyRef.current)) {
      afterClose.current = then
    }
    return resumeClose()
  }
  /** Goes on with the last Close once a prompt it raised is answered. */
  const resumeClose = async (includePending = false): Promise<void> => {
    if (busyRef.current || settled.current || gone.current) {
      return
    }
    if (editor.hasUnadded && !includePending) {
      showPanel()
      editor.setConfirm({ reason: 'close' })
      return
    }
    if (!videoTab && notes.length > 0) {
      const destination = resolveDestination()
      const status = nativeChatNotesDestinationStatus(destination)
      if (!status.ok) {
        showError(nativeChatNotesCloseBlockedText(t, status.blocked), discard)
        return
      }
      if (!loaded) {
        showError(
          t('components.native-chat.notes.imageNotReady', 'The image isn’t ready yet.'),
          discard
        )
        return
      }
      if (!destination || !(await handOff(destination))) {
        return
      }
    }
    closeViewer()
  }
  const saveAndReturn = (): void => {
    if (!busyRef.current) {
      afterClose.current = null
      void resumeClose(true)
    }
  }
  return { close, resumeClose, saveAndReturn, sendNotes: notes }
}

type GoneViewer = {
  notes: readonly NativeChatMediaNote[]
  loaded: NativeChatMediaLoaded | null
  title: string
}

/** Hands the notes of a viewer that went away without closing to the current primary message box
 *  for its original draft in the original chat root, or posts the loss notice in that draft. */
async function handOffFromGoneViewer(
  gone: GoneViewer,
  scopeKey: string | null,
  destination: NativeChatNotesDestination | null,
  t: typeof translate
): Promise<void> {
  const { notes, loaded, title } = gone
  if (!scopeKey) {
    // No primary message box was ever seen while the viewer was open: nowhere to add or report them.
    return
  }
  const lost = (): void => showGoneNotAdded(scopeKey, title, t)
  if (
    !destination ||
    destination.scopeKey !== scopeKey ||
    !loaded ||
    !nativeChatNotesDestinationStatus(destination).ok
  ) {
    lost()
    return
  }
  try {
    await attachNativeChatNotes({
      destination,
      mediaName: title,
      notes,
      frame: loaded.frame,
      hold: loaded.hold
    })
  } catch (error) {
    console.error('[native-chat] notes hand-off failed', error)
    lost()
  }
}

/** The notes of a viewer that went are gone with it: the line stays until the user has seen it,
 *  even when they come back to the chat later. */
function showGoneNotAdded(scopeKey: string, title: string, t: typeof translate): void {
  showNativeChatNotesNotice(scopeKey, {
    text: t('components.native-chat.notes.goneNotAdded', 'Notes on {{name}} weren’t added.', {
      name: title
    })
  })
}
