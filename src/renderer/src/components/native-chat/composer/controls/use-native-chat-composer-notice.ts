import { useCallback, useMemo, useState } from 'react'
import type {
  NativeChatComposerNotice,
  NativeChatComposerNoticeContent
} from './native-chat-composer-notice'
import type { NativeChatComposerErrorDetail } from './native-chat-composer-error-detail'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { StructuredConversationCommandCauses } from '../../session/structured/writes/structured-conversation-command-send'

type ComposerErrorLine = NativeChatComposerNoticeContent &
  Pick<NativeChatComposerErrorDetail, 'refusedWhile'>

/** The composer's own paste and attachment notice, after the chat's notices and the input hold. */
export function useNativeChatComposerNotice(
  chatNotices?: readonly NativeChatComposerNotice[],
  holdNotice?: NativeChatComposerNotice | null,
  scopeKey?: string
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
  const notices = useMemo(
    () => [
      ...(chatNotices ?? []),
      ...(holdNotice ? [holdNotice] : []),
      ...(notice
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
    [chatNotices, holdNotice, notice, setNotice]
  )
  return { notices, setNotice }
}

/** Retain send/command errors until dismissed or replaced; drop refusals when their visible blocking cause ends. */
export function useNativeChatComposerError(
  causes: StructuredConversationCommandCauses,
  sessionKey?: string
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
      setLineState({
        sessionKey,
        line:
          text === null
            ? null
            : {
                text,
                ...(detail?.errorText ? { errorText: detail.errorText } : {}),
                ...(detail?.refusedWhile ? { refusedWhile: detail.refusedWhile } : {})
              }
      }),
    [sessionKey]
  )
  const shown = line !== null && (!line.refusedWhile || causes[line.refusedWhile]) ? line : null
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
