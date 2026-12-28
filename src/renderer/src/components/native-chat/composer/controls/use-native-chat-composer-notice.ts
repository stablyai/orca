import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { hiddenCharacterRemovalNotice } from '../../../../../../shared/text/prompt-hidden-characters'
import {
  clearNativeChatHiddenCharacters,
  useNativeChatHiddenCharacters
} from './native-chat-hidden-characters'
import type {
  NativeChatComposerNotice,
  NativeChatComposerNoticeContent
} from './native-chat-composer-notice'
import type { NativeChatComposerErrorDetail } from './native-chat-composer-error-detail'
import { useNativeChatNotesNotice } from '../../media/notes/native-chat-notes-notice'
import { nativeChatPasteNotSavedNotice } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import { nativeChatHasUnsavedPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { StructuredConversationCommandCauses } from '../../session/structured/writes/structured-conversation-command-send'

type ComposerErrorLine = NativeChatComposerNoticeContent &
  Pick<NativeChatComposerErrorDetail, 'refusedWhile'>

/** Says what hidden characters left text added to this draft, until dismissed or the draft empties. */
export function useNativeChatHiddenCharactersNotice(
  scopeKey: string | undefined,
  draft: string
): NativeChatComposerNotice | null {
  const removal = useNativeChatHiddenCharacters(scopeKey)
  // A draft that held text and is now empty was sent or cleared; one still loading never held any.
  const heldText = useRef(false)
  // Only a mounted composer shows it, so it goes when the composer does.
  useEffect(() => {
    heldText.current = false
    return () => {
      if (scopeKey) {
        clearNativeChatHiddenCharacters(scopeKey)
      }
    }
  }, [scopeKey])
  useEffect(() => {
    if (draft !== '') {
      heldText.current = true
    } else if (heldText.current && scopeKey) {
      heldText.current = false
      clearNativeChatHiddenCharacters(scopeKey)
    }
  }, [draft, scopeKey])
  return useMemo(
    () =>
      removal && scopeKey
        ? {
            key: 'hidden-characters',
            kind: 'hidden-characters',
            text: hiddenCharacterRemovalNotice(removal, translate),
            onDismiss: () => clearNativeChatHiddenCharacters(scopeKey)
          }
        : null,
    [removal, scopeKey]
  )
}

/** The composer's own paste and attachment notice, after the chat's notices and the input hold. */
export function useNativeChatComposerNotice(
  chatNotices?: readonly NativeChatComposerNotice[],
  holdNotice?: NativeChatComposerNotice | null,
  /** The draft scope, whose notes and hidden-character lines show here too. */
  scopeKey?: string,
  draft = ''
): {
  notices: readonly NativeChatComposerNotice[]
  setNotice: (text: string | null, errorText?: string, mode?: 'if-empty') => void
} {
  const [noticeState, setNoticeState] = useState<{
    scopeKey: string | undefined
    content: NativeChatComposerNoticeContent | null
  }>({ scopeKey, content: null })
  const notice = noticeState.scopeKey === scopeKey ? noticeState.content : null
  const pasteNotSaved = nativeChatPasteNotSavedNotice()
  const clearNotice = useCallback(() => setNoticeState({ scopeKey, content: null }), [scopeKey])
  const setNotice = useCallback(
    (text: string | null, errorText?: string, mode?: 'if-empty') =>
      setNoticeState((current) =>
        (mode === 'if-empty' && current.scopeKey === scopeKey && current.content) ||
        (text === null &&
          scopeKey !== undefined &&
          current.scopeKey === scopeKey &&
          current.content?.text === pasteNotSaved &&
          nativeChatHasUnsavedPastedText(scopeKey))
          ? current
          : {
              scopeKey,
              content: text === null ? null : { text, ...(errorText ? { errorText } : {}) }
            }
      ),
    [pasteNotSaved, scopeKey]
  )
  const notesNotice = useNativeChatNotesNotice(scopeKey)
  const hiddenCharactersNotice = useNativeChatHiddenCharactersNotice(scopeKey, draft)
  const chatPaste = chatNotices?.find((line) => line.text === pasteNotSaved)
  const noUnsavedPaste =
    (chatPaste !== undefined || notice?.text === pasteNotSaved) &&
    scopeKey !== undefined &&
    !nativeChatHasUnsavedPastedText(scopeKey, draft)
  const staleChatPaste = noUnsavedPaste ? chatPaste : undefined
  // A paste refused for the reason a live row already gives leaves with that row; an unsaved-paste refusal leaves once none remain.
  const dropped =
    notice !== null &&
    ((noUnsavedPaste && notice.text === pasteNotSaved) ||
      [...(chatNotices ?? []), holdNotice].some((line) => line?.text === notice.text))
  if (dropped) {
    setNoticeState({ scopeKey, content: null })
  }
  useEffect(() => {
    staleChatPaste?.onDismiss?.()
  }, [staleChatPaste])
  const notices = useMemo(
    () => [
      ...(staleChatPaste
        ? (chatNotices ?? []).filter((line) => line !== staleChatPaste)
        : (chatNotices ?? [])),
      ...(holdNotice ? [holdNotice] : []),
      ...(notesNotice ? [notesNotice] : []),
      ...(hiddenCharactersNotice ? [hiddenCharactersNotice] : []),
      ...(notice && !dropped
        ? [
            {
              key: 'composer-attachment',
              kind: 'attachment' as const,
              ...notice,
              onDismiss: clearNotice
            }
          ]
        : [])
    ],
    [
      chatNotices,
      clearNotice,
      dropped,
      hiddenCharactersNotice,
      holdNotice,
      notesNotice,
      notice,
      staleChatPaste
    ]
  )
  return { notices, setNotice }
}

/** Retain send/command errors until dismissed or replaced; drop refusals when their visible blocking cause ends. */
export function useNativeChatComposerError(
  causes: StructuredConversationCommandCauses,
  sessionKey?: string,
  /** A live row's text: an error in its words adds no second line to outlive that row. */
  liveNoticeText?: string
): {
  composerError: (NativeChatComposerNoticeContent & { onDismiss: () => void }) | null
  reportComposerError: NativeChatStructuredComposerTransport['onError']
} {
  const [lineState, setLineState] = useState<{
    sessionKey: string | undefined
    line: ComposerErrorLine | null
  }>({ sessionKey, line: null })
  const line = lineState.sessionKey === sessionKey ? lineState.line : null
  const reportComposerError = useCallback<NativeChatStructuredComposerTransport['onError']>(
    (text, detail) =>
      setLineState((previous) => {
        if (text === null && detail?.refusedWhile) {
          return previous.sessionKey === sessionKey &&
            previous.line?.refusedWhile === detail.refusedWhile
            ? { sessionKey, line: null }
            : previous
        }
        return {
          sessionKey,
          line:
            text === null
              ? null
              : {
                  text,
                  ...(detail?.errorText ? { errorText: detail.errorText } : {}),
                  ...(detail?.refusedWhile ? { refusedWhile: detail.refusedWhile } : {})
                }
        }
      }),
    [sessionKey]
  )
  const shown =
    line !== null &&
    line.text !== liveNoticeText &&
    (!line.refusedWhile || line.refusedWhile === 'mentionHold' || causes[line.refusedWhile])
      ? line
      : null
  // Dropped, not hidden: the cause coming back later is not what this refusal was about.
  if (line !== null && shown === null) {
    setLineState({ sessionKey, line: null })
  }
  const composerError = useMemo(
    () =>
      shown
        ? {
            text: shown.text,
            ...(shown.errorText ? { errorText: shown.errorText } : {}),
            onDismiss: () => setLineState({ sessionKey, line: null })
          }
        : null,
    [sessionKey, shown]
  )
  return { composerError, reportComposerError }
}
