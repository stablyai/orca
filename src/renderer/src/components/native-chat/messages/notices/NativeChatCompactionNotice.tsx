import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import {
  nativeChatCompactionDetails,
  nativeChatCompactionSizes
} from '../../../../../../shared/native-chat/native-chat-context-usage-summary'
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
  messageId
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'compaction' }>
  agentName?: string
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { open, setOpen } = useNativeChatDisclosure(
    messageId ? `compaction:${messageId}` : undefined,
    false
  )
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
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="chat" className="w-full justify-center">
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
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <CompactionDetails look={look} />
      </CollapsibleContent>
    </Collapsible>
  )
}

function CompactionDetails({ look }: { look: AgentSessionCompactionTokens }): React.JSX.Element {
  const t = useTranslate()
  const evidence = look.evidence
  const provenance = [
    evidence?.provider,
    evidence?.model,
    look.idle
      ? undefined
      : evidence?.trigger === 'auto'
        ? t('components.native-chat.notices.compactionAuto', 'Automatic')
        : evidence?.trigger === 'manual'
          ? t('components.native-chat.notices.compactionManual', 'Manual')
          : null,
    evidence?.firstKeptId
      ? t('components.native-chat.notices.compactionKept', 'First retained entry · {{entry}}', {
          entry: evidence.firstKeptId
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const measurement = !look.tokensAfter
    ? look.tokensBefore
      ? t('components.native-chat.notices.compactionNoAfter', 'After · not reported')
      : null
    : evidence?.measurement === 'usage'
      ? t(
          'components.native-chat.notices.compactionUsage',
          'Usage at start and last update during compaction'
        )
      : evidence?.measurement === 'estimated'
        ? t(
            'components.native-chat.notices.compactionEstimate',
            'The size after compaction is estimated.'
          )
        : evidence?.measurement === 'boundary'
          ? t('components.native-chat.notices.compactionReported', 'Counts reported at compaction')
          : null
  const { before, after, change } = nativeChatCompactionDetails(look, useIntlLocale())
  return (
    <div className="mt-1 space-y-2 rounded-lg border border-border px-3 py-2.5 text-sm text-chat-foreground">
      {provenance && (
        <div className="select-text break-words text-xs font-medium">{provenance}</div>
      )}
      {before || after ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-chat-foreground-faint">
          {before && (
            <span>
              {t(
                'components.native-chat.notices.compactionBefore',
                'Before · {{countText}} tokens',
                { countText: before }
              )}
            </span>
          )}
          {after && (
            <span>
              {t('components.native-chat.notices.compactionAfter', 'After · {{countText}} tokens', {
                countText: after
              })}
            </span>
          )}
          {change && <span className="font-medium text-chat-foreground">{change}</span>}
        </div>
      ) : null}
      {measurement && <div className="text-xs text-chat-foreground-faint">{measurement}</div>}
      {look.summary ? (
        <>
          <div className="text-xs font-medium">
            {t('components.native-chat.notices.compactionSummary', 'Compaction summary')}
          </div>
          <div className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words select-text scrollbar-sleek">
            {look.summary}
          </div>
          {look.summaryTruncated && (
            <div className="text-xs text-chat-foreground-faint">
              {t(
                'components.native-chat.notices.compactionTruncated',
                'Only the beginning of the summary was saved.'
              )}
            </div>
          )}
        </>
      ) : (
        <div className="text-xs text-chat-foreground-faint">
          {t(
            'components.native-chat.notices.compactionUnavailable',
            'No readable summary is available for this compaction.'
          )}
        </div>
      )}
    </div>
  )
}
