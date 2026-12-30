import { useContext } from 'react'
import { Button } from '@/components/ui/button'
import { joinSentences } from '#shared/text/sentence-joining'
import {
  NativeChatForkContext,
  NativeChatLockedForkContext
} from '../actions/native-chat-fork-context'
import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import { ANTIGRAVITY_VERIFICATION_REQUIRED } from '#shared/agent-accounts/antigravity/antigravity-account-verification'
import type { NativeChatTextBlock } from '#shared/native-chat/native-chat-types'
import type { NativeChatNoticeTone } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { useNativeChatNoticeAuthRecovery } from '../../antigravity-auth/NativeChatAntigravityAuthRecovery'
import { nativeChatProviderDetails } from '../diagnostics/NativeChatProviderDetails'
import { NativeChatNoticeCard } from './NativeChatNoticeCard'
import {
  nativeChatNoticeTitle,
  nativeChatNoticeWords,
  type NativeChatNoticeWords
} from './native-chat-notice-words'

type ProblemNoticeProps = {
  block: NativeChatTextBlock
  agentName: string | undefined
  tone: NativeChatNoticeTone | null
  words: string | NativeChatNoticeWords
  /** The failure's own report, kept behind Details. */
  detail?: string
  action?: React.ReactNode
  messageId?: string
  /** The row where it has no tone and nothing to offer. */
  plain: React.ReactNode
}

/** A notice that leads with the plain cause when Orca knows it; the raw report then moves to Details. */
export function NativeChatProblemNotice({
  block,
  agentName,
  tone,
  words: given,
  detail,
  action,
  messageId,
  plain
}: ProblemNoticeProps): React.ReactNode {
  const t = useTranslate()
  const locale = useIntlLocale()
  const recovery = useNativeChatNoticeAuthRecovery({ block, agentName })
  if (!tone && !recovery) {
    return plain
  }
  const own = typeof given === 'string' ? nativeChatNoticeWords(given, locale) : given
  const cause = recovery?.cause
  const report =
    cause && typeof given === 'string' && given.trim() !== cause
      ? [given, detail].filter(Boolean).join('\n\n')
      : detail
  const words = cause
    ? { title: nativeChatNoticeTitle(cause), detail: recovery.offer ?? undefined }
    : block.text === ANTIGRAVITY_VERIFICATION_REQUIRED
      ? { title: t('accounts.antigravity.verificationTitle', 'Account verification required') }
      : { ...own, detail: [own.detail, recovery?.offer].filter(Boolean).join(' ') || undefined }
  return (
    <NativeChatNoticeCard
      tone={tone ?? 'error'}
      words={words}
      action={action}
      recovery={recovery?.actions}
      details={nativeChatProviderDetails(block, report, t)}
      messageId={messageId}
    />
  )
}

export function NativeChatLockedConversationNotice({
  rowId,
  words,
  ...props
}: ProblemNoticeProps & { rowId: string | undefined; words: string }): React.JSX.Element {
  const t = useTranslate()
  const locked = useContext(NativeChatLockedForkContext)
  const fork = useContext(NativeChatForkContext)
  if (
    !locked ||
    rowId !== locked.noticeId ||
    fork?.support.kind !== 'known' ||
    !fork.forkableItemIds.has(locked.throughItemId)
  ) {
    return <NativeChatProblemNotice {...props} words={words} />
  }
  const hint = t(
    'components.native-chat.fork.lockedHint',
    'Or fork from the last reply and send your message in the new chat.'
  )
  return (
    <NativeChatProblemNotice
      {...props}
      words={joinSentences([words, hint])}
      action={
        <Button
          type="button"
          size="toolbar"
          disabled={fork.pendingItemId !== null}
          onClick={() => void fork.request(locked.throughItemId)}
        >
          {fork.pendingItemId !== null
            ? t('components.native-chat.fork.pending', 'Forking this chat…')
            : t('components.native-chat.fork.lockedAction', 'Fork chat')}
        </Button>
      }
    />
  )
}

/** A past usage limit's sign-in offer, where the limit itself is no longer said in the transcript. */
export function NativeChatPastLimitNotice({
  block,
  agentName
}: Pick<ProblemNoticeProps, 'block' | 'agentName'>): React.JSX.Element | null {
  const recovery = useNativeChatNoticeAuthRecovery({ block, agentName, standalone: true })
  return recovery?.cause ? (
    <NativeChatNoticeCard
      tone="warning"
      words={{
        title: nativeChatNoticeTitle(recovery.cause),
        detail: recovery.offer ?? undefined
      }}
      recovery={recovery.actions}
    />
  ) : null
}
