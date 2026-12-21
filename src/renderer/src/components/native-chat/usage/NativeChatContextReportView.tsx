import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { nativeChatContextCategoryLabel } from './NativeChatContextUsageRing'
import type {
  AgentSessionContextCategoryDetails,
  AgentSessionContextItem,
  AgentSessionContextReportResult
} from '../../../../../shared/agent-session/conversation-context/agent-session-context-details'
import type { StructuredAgentContextUsage } from '../../../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import {
  contextUsageRingReadout,
  contextUsageShare,
  formatContextTokenCount,
  keyContextUsageRows,
  summarizeContextUsage
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import {
  contextItemSourceLabel,
  contextLabelText,
  groupContextItems
} from './native-chat-context-report-items'

export function NativeChatContextReportView({
  result,
  usage,
  agentLabel,
  onRetry
}: {
  result: AgentSessionContextReportResult | null
  /** The card's totals, shown until the agent answers and where it can't. */
  usage: StructuredAgentContextUsage
  agentLabel: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const details = result?.status === 'ok' ? result.details : null
  const { filled, tokens } = contextUsageRingReadout(
    summarizeContextUsage(details ? { ...details, estimated: false } : usage)
  )
  const { windowTokens, percentage } = details ?? usage
  const shown: readonly AgentSessionContextCategoryDetails[] = (details ?? usage).categories
  const categories = shown
    .filter((category) => category.tokens > 0)
    .sort((left, right) => right.tokens - left.tokens)
  const counted = categories.filter((category) => !category.deferred)
  const deferred = categories.filter((category) => category.deferred)
  return (
    <div className="space-y-3 p-3 text-sm text-foreground">
      <div className="px-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-medium">{details?.model ?? agentLabel}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {tokens ? `${tokens.used}/${tokens.window} (${percentage}%)` : `${percentage}%`}
          </span>
        </div>
        <Progress
          value={filled}
          aria-label={t(
            'components.native-chat.contextUsage.percentLabel',
            'Context {{percent}}% used',
            {
              percent: String(percentage)
            }
          )}
          className="mt-2 h-1.5"
        />
        {details?.autoCompactAtTokens ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t(
              'components.native-chat.contextReport.autoCompact',
              'Compacts on its own at {{tokens}}',
              {
                tokens: formatContextTokenCount(details.autoCompactAtTokens)
              }
            )}
          </p>
        ) : null}
      </div>
      <ReportStatus result={result} agentLabel={agentLabel} onRetry={onRetry} />
      <CategoryList categories={counted} windowTokens={windowTokens} />
      {deferred.length > 0 ? (
        <div className="border-t border-border pt-3">
          <p className="px-2 pb-1 text-xs text-muted-foreground">
            {t(
              'components.native-chat.contextUsage.deferredNote',
              'Loaded on demand. Not counted in the used total.'
            )}
          </p>
          <CategoryList categories={deferred} windowTokens={windowTokens} />
        </div>
      ) : null}
    </div>
  )
}

function ReportStatus({
  result,
  agentLabel,
  onRetry
}: {
  result: AgentSessionContextReportResult | null
  agentLabel: string
  onRetry: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (result?.status === 'ok') {
    return null
  }
  return (
    <div
      role="status"
      className="flex items-center gap-2 px-2 text-xs text-muted-foreground"
      aria-busy={result === null}
    >
      {result === null ? (
        <>
          <LoadingSpinner className="size-3" />
          {t('components.native-chat.contextReport.loading', 'Loading details…')}
        </>
      ) : result.status === 'failed' ? (
        <>
          {t('components.native-chat.contextReport.failed', 'Details couldn’t be loaded.')}
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            {t('components.native-chat.contextReport.retry', 'Retry')}
          </Button>
        </>
      ) : result.status === 'not-running' ? (
        t(
          'components.native-chat.contextReport.notRunning',
          '{{agent}} isn’t running, so these are the last totals it reported. Send a message, then open this again for details.',
          { agent: agentLabel }
        )
      ) : (
        t(
          'components.native-chat.contextReport.unsupported',
          'Details aren’t available for this chat.'
        )
      )}
    </div>
  )
}

function CategoryList({
  categories,
  windowTokens
}: {
  categories: readonly AgentSessionContextCategoryDetails[]
  windowTokens: number | null
}): React.JSX.Element {
  return (
    <ul>
      {keyContextUsageRows(categories).map(({ key, row }) => (
        <li key={key}>
          <CategoryRow category={row} windowTokens={windowTokens} />
        </li>
      ))}
    </ul>
  )
}

function CategoryRow({
  category,
  windowTokens
}: {
  category: AgentSessionContextCategoryDetails
  windowTokens: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const items = category.items ?? []
  const row = (
    <span className="flex min-w-0 flex-1 items-center gap-2 px-2 font-normal">
      <span className="flex size-3.5 shrink-0 items-center text-muted-foreground">
        {items.length > 0 ? (
          <ChevronRight
            aria-hidden
            className="size-3.5 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
        ) : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{nativeChatContextCategoryLabel(category, t)}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {formatContextTokenCount(category.tokens)}
      </span>
      {/* Deferred rows sit outside the window, so a share of it would mislead. */}
      {category.deferred ? null : (
        <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">
          {contextUsageShare(category.tokens, windowTokens)}%
        </span>
      )}
    </span>
  )
  if (items.length === 0) {
    return <div className="flex py-2 text-sm">{row}</div>
  }
  return (
    <Collapsible>
      <CollapsibleTrigger variant="row">{row}</CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pb-2 pl-7.5">
          {category.itemsEstimated ? (
            <p className="px-2 pb-1 text-xs text-muted-foreground">
              {t(
                'components.native-chat.contextReport.estimated',
                'Estimates, so they may not add up to the total.'
              )}
            </p>
          ) : null}
          <CategoryItems items={items} more={category.moreItems ?? 0} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function CategoryItems({
  items,
  more
}: {
  items: readonly AgentSessionContextItem[]
  more: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2 text-xs">
      {groupContextItems(items).map((group) => {
        const groupName = group.name && contextLabelText(group.name, group.label, t)
        return (
          <div key={group.name ?? ''}>
            {groupName ? (
              <div className="flex items-baseline justify-between gap-3 px-2 py-0.5 font-medium">
                <span className="min-w-0 truncate">{groupName}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatContextTokenCount(group.tokens)}
                </span>
              </div>
            ) : null}
            <ul aria-label={groupName}>
              {keyContextUsageRows(group.items).map(({ key, row: item }) => (
                <li key={key} className="flex items-baseline justify-between gap-3 px-2 py-0.5">
                  {/* Wraps, so a long path keeps its file name. */}
                  <span className="min-w-0 wrap-anywhere">
                    {contextLabelText(item.name, item.nameLabel, t)}
                  </span>
                  {/* A long plugin name truncates so it never squeezes the item's name. */}
                  <span className="flex min-w-0 max-w-1/2 shrink-0 gap-3 text-muted-foreground">
                    {item.source ? (
                      <span
                        className="min-w-0 truncate"
                        title={contextItemSourceLabel(item.source, t)}
                      >
                        {contextItemSourceLabel(item.source, t)}
                      </span>
                    ) : null}
                    <span className="shrink-0 tabular-nums">
                      {formatContextTokenCount(item.tokens)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {more > 0 ? (
        <p className="px-2 text-muted-foreground">
          {t('components.native-chat.contextReport.more', '{{count}} more not shown', {
            count: more
          })}
        </p>
      ) : null}
    </div>
  )
}
