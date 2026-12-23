import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  findStrandedLaunchDraftForScope,
  hasStrandedLaunchDraftOffers,
  subscribeStrandedLaunchDraftOffers
} from '../../drafts/native-chat-launch-draft-checkpoint'
import {
  dismissStrandedLaunchDraft,
  restoreStrandedLaunchDraft
} from '../../drafts/native-chat-launch-draft-recovery'
import { resolveNativeChatComposerDraftOwner } from '../../drafts/native-chat-composer-draft-memory'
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

function useStrandedLaunchDraftNotice(scope?: string): NativeChatComposerNotice | null {
  const t = useTranslate()
  const offer = useSyncExternalStore(subscribeStrandedLaunchDraftOffers, () =>
    scope && hasStrandedLaunchDraftOffers()
      ? findStrandedLaunchDraftForScope(scope, resolveNativeChatComposerDraftOwner(scope))
      : null
  )
  return useMemo(() => {
    if (!scope || !offer) {
      return null
    }
    const { sourceScope } = offer
    return {
      key: sourceScope,
      kind: 'draft-recovery',
      text: t('components.native-chat.notices.launchDraft', 'Unsent draft from worktree creation'),
      action: {
        label: t('components.native-chat.notices.restoreDraft', 'Restore'),
        onClick: () => {
          void restoreStrandedLaunchDraft(
            sourceScope,
            scope,
            resolveNativeChatComposerDraftOwner(scope)
          )
        }
      },
      onDismiss: () => void dismissStrandedLaunchDraft(sourceScope)
    }
  }, [scope, offer, t])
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
  setNotice: (text: string | null, errorText?: string) => void
} {
  const [noticeState, setNoticeState] = useState<{
    scopeKey: string | undefined
    content: NativeChatComposerNoticeContent | null
  }>({ scopeKey, content: null })
  const notice = noticeState.scopeKey === scopeKey ? noticeState.content : null
  const setNotice = useCallback(
    (text: string | null, errorText?: string) =>
      setNoticeState({
        scopeKey,
        content: text === null ? null : { text, ...(errorText ? { errorText } : {}) }
      }),
    [scopeKey]
  )
  const launchNotice = useStrandedLaunchDraftNotice(scopeKey)
  const notesNotice = useNativeChatNotesNotice(scopeKey)
  const hiddenCharactersNotice = useNativeChatHiddenCharactersNotice(scopeKey, draft)
  // A paste refused for the reason a live row already gives leaves with that row.
  const echoed =
    notice !== null &&
    [...(chatNotices ?? []), holdNotice].some((line) => line?.text === notice.text)
  useEffect(() => {
    if (echoed) {
      setNotice(null)
    }
  }, [echoed, setNotice])
  const notices = useMemo(
    () => [
      ...(chatNotices ?? []),
      ...(holdNotice ? [holdNotice] : []),
      ...(launchNotice ? [launchNotice] : []),
      ...(notesNotice ? [notesNotice] : []),
      ...(hiddenCharactersNotice ? [hiddenCharactersNotice] : []),
      ...(notice && !echoed
        ? [
            {
              key: 'composer-attachment',
              kind: 'attachment' as const,
              ...notice,
              onDismiss: () => setNotice(null)
            }
          ]
        : [])
    ],
    [
      chatNotices,
      holdNotice,
      launchNotice,
      notesNotice,
      hiddenCharactersNotice,
      notice,
      echoed,
      setNotice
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
