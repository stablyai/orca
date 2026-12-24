import { useContext } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { NativeChatRewindAction } from '../actions/NativeChatRewindAction'
import { NativeChatRewindContext } from '../actions/native-chat-rewind-context'
import { nativeChatCompactionSizes } from '../../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatCompactionRow } from './NativeChatCompactionRow'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import { agentSessionFailureDetailText } from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { agentSessionFailureSentence } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  NATIVE_CHAT_NOTICE_COPY,
  type NativeChatNoticeLook
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import type { AgentSessionCompactionTokens } from '../../../../../../shared/agent-session/conversation-context/agent-session-compaction'

// Literal keys with literal fallbacks: a dynamic key registers no catalog reference.
function compactionSizesText(
  tokens: AgentSessionCompactionTokens,
  t: Translate
): string | undefined {
  const sizes = nativeChatCompactionSizes(tokens)
  switch (sizes?.copy) {
    case 'tokens':
      return t(
        'components.native-chat.notices.compactionTokens',
        '{{before}} → {{after}} tokens',
        sizes.values
      )
    case 'tokensBefore':
      return t(
        'components.native-chat.notices.compactionTokensBefore',
        'from {{before}} tokens',
        sizes.values
      )
    case 'tokensAfter':
      return t(
        'components.native-chat.notices.compactionTokensAfter',
        'now {{after}} tokens',
        sizes.values
      )
    case undefined:
      return undefined
  }
}

/** A finished compaction with the sizes its provider reported, or the one that failed and why. */
export function NativeChatCompactionNotice({
  look,
  agentName,
  rowId
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  agentName?: string
  rowId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const rewind = useContext(NativeChatRewindContext)
  const commandId = rowId ? rewind?.compactionTargets?.get(rowId) : undefined
  return look.failure ? (
    <NativeChatCompactionRow
      state="failed"
      detail={agentSessionFailureDetailText(look.failure)}
      label={agentSessionFailureSentence(
        look.failure,
        'row',
        { agentName },
        sayAgentSessionFailureTranslated
      )}
    />
  ) : (
    <NativeChatCompactionRow
      label={
        look.idle
          ? t(
              'components.native-chat.notices.idleCompaction',
              NATIVE_CHAT_NOTICE_COPY.idleCompaction
            )
          : t('components.native-chat.notices.compaction', NATIVE_CHAT_NOTICE_COPY.compaction)
      }
      sizes={compactionSizesText(look, t)}
      action={
        rewind && commandId ? (
          <NativeChatRewindAction itemId={commandId} rewind={rewind} beforeCompaction />
        ) : undefined
      }
    />
  )
}
