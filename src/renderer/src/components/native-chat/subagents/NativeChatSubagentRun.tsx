import { memo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { nativeChatSubagentGroupHeader } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-group-header'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { normalizeSubagentState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import {
  subagentEntryDetail,
  subagentEntryRunsOn,
  subagentGivenName,
  subagentRoleLabel
} from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentGroupBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { NativeChatEventRow } from '../messages/events/NativeChatEventRow'
import { useNativeChatSubagentNeedsYou } from './native-chat-subagent-sheet-context'
import {
  sayNativeChatSubagentGroupTranslated as say,
  sayNativeChatSubagentGroupWith,
  sayNativeChatSubagentStateHeading
} from './native-chat-subagent-group-words-text'
import { sayNativeChatSessionOptionTranslated as sayOption } from '../session/options/controls/native-chat-session-option-labels-text'

/** Leaf so the shared 1s clock re-renders only the digits, never the roster. */
export function SubagentElapsed({
  startedAt,
  settledAt,
  counting
}: {
  startedAt: number
  settledAt: number | null
  counting: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(1_000, counting)
  const end = counting ? now : (settledAt ?? now)
  return <>{formatNativeChatDuration(Math.max(0, (end - startedAt) / 1000), t)}</>
}

/** What it is doing, or once settled its result, then its role, where it runs and its tokens; null when it has none. */
function subagentDetails(
  agent: NativeChatSubagentEntry,
  t: Translate
): { text: string; result: string; facts: string } | null {
  const working = normalizeSubagentState(agent.state) === 'working'
  const text = working ? (subagentEntryDetail(agent) ?? '') : ''
  const result = working ? '' : (agent.lastMessage?.trim() ?? '')
  const facts = [
    subagentRoleLabel(agent.agentType, t),
    subagentEntryRunsOn(agent, sayOption),
    typeof agent.tokens === 'number'
      ? say('tokens', { value0: formatContextTokenCount(agent.tokens) })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  return text || result || facts ? { text, result, facts } : null
}

/** One subagent in words: "Subagent", its name, then its state unless it finished or is idle. Opens to
 *  what it is doing or its result, with the way into its own chat; with neither, the row goes there. */
function NativeChatSubagentRow({
  agent,
  listed,
  disclosureKey,
  onOpen
}: {
  agent: NativeChatSubagentEntry
  /** Under a summary that already says these are subagents. */
  listed: boolean
  disclosureKey?: string
  onOpen?: (agentId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = normalizeSubagentState(agent.state)
  const needsYou = useNativeChatSubagentNeedsYou([agent])
  const stateWord = needsYou
    ? t('components.native-chat.subagents.needsYou', 'Needs you')
    : state === 'completed' || state === 'idle'
      ? null
      : sayNativeChatSubagentStateHeading(state)
  const details = subagentDetails(agent, t)
  const name = subagentGivenName(agent.label)
  const saysKind = !listed || name === '' || name !== agent.label.trim()
  const kind = t('components.native-chat.subagents.unnamed', 'Subagent')
  const words = [saysKind ? kind : null, name].filter(Boolean).join(' ')
  const openLabel = t('components.native-chat.backgroundTasks.openAgent', 'Open {{value0}}', {
    value0: words
  })
  return (
    <NativeChatEventRow
      label={[details || !onOpen ? words : openLabel, stateWord].filter(Boolean).join(', ')}
      cutTitle={name}
      onOpen={onOpen ? () => onOpen(agent.id) : undefined}
      chevronInline
      timestamp={agent.startedAt ?? null}
      disclosureKey={disclosureKey}
      details={
        details ? (
          <>
            {details.text ? <p>{details.text}</p> : null}
            {details.result ? (
              <NativeChatMarkdown
                content={details.result}
                variant="document"
                renderCodeBlock={NativeChatCodeBlock}
                className="text-sm"
              />
            ) : null}
          </>
        ) : null
      }
      detailsFooter={
        <div
          className={cn(
            'flex flex-wrap gap-x-3 gap-y-1 text-xs text-chat-foreground-faint',
            (details?.text || details?.result) && 'mt-1.5'
          )}
        >
          {details?.facts}
          {onOpen ? (
            <button
              type="button"
              aria-label={openLabel}
              onClick={() => onOpen(agent.id)}
              className="ml-auto rounded-sm font-medium text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('components.native-chat.importDone.open', 'Open')}
            </button>
          ) : null}
        </div>
      }
    >
      {saysKind ? <span className="shrink-0">{kind}</span> : null}
      {name ? <span className="truncate text-chat-foreground">{name}</span> : null}
      {stateWord ? (
        <span
          className={cn(
            'shrink-0',
            needsYou && 'text-agent-question-text',
            state === 'failed' && 'text-destructive'
          )}
        >
          {stateWord}
        </span>
      ) : null}
    </NativeChatEventRow>
  )
}

/** The summary with each given phrase colored where the translation puts it. */
function colorPhrases(
  summary: string,
  phrases: readonly [phrase: string | null, className: string][]
): React.ReactNode[] {
  return phrases.reduce<React.ReactNode[]>(
    (parts, [phrase, className]) =>
      parts.flatMap((part) => {
        if (!phrase || typeof part !== 'string' || !part.includes(phrase)) {
          return [part]
        }
        const at = part.lastIndexOf(phrase)
        const colored = (
          <span key={className} className={className}>
            {phrase}
          </span>
        )
        return [part.slice(0, at), colored, part.slice(at + phrase.length)]
      }),
    [summary]
  )
}

/** A turn's subagents under one summary row, one row each once opened; a lone subagent is its own row.
 *  Trust journal child states: children outlive their spawning turn, and only host/provider
 *  settlement proves lost contact. */
export function NativeChatSubagentRun({
  block,
  disclosureId,
  onOpenSubagent
}: {
  block: NativeChatSubagentGroupBlock
  /** Remembers the reader's open/closed choice past this row's lifetime. */
  disclosureId?: string
  onOpenSubagent?: (agentId: string) => void
}): React.JSX.Element | null {
  // `t` changes with the UI language and its catalogs, so the derived words follow them.
  const t = useTranslate()
  const header = nativeChatSubagentGroupHeader(block.agents, sayNativeChatSubagentGroupWith(t))
  // A lone subagent's own row watches for its prompt.
  const needsYou = useNativeChatSubagentNeedsYou(header.total > 1 ? block.agents : [])
  if (header.total === 0) {
    return null
  }
  if (header.total === 1) {
    // One row either way, and its name says more than "1 subagent".
    return (
      <NativeChatSubagentRows block={block} disclosureId={disclosureId} onOpen={onOpenSubagent} />
    )
  }
  const { working, headline, alertState, alert, clockStartedAt } = header
  const verdict = needsYou
    ? t('components.native-chat.subagents.needsYou', 'Needs you')
    : header.verdict
  const summary =
    alert === null
      ? verdict
      : t('components.native-chat.subagents.summaryWithAlert', '{{verdict}} +{{alert}}', {
          verdict,
          alert
        })
  const failed = (alertState ?? header.verdictState) === 'failed' ? (alert ?? verdict) : null
  return (
    // Closed until the reader opens it: a turn can start many subagents, and the reply matters more.
    <NativeChatEventRow
      label={[headline, summary, header.tokens].filter(Boolean).join(', ')}
      cutTitle=""
      disclosureKey={
        disclosureId === undefined ? undefined : `subagent-roster:${disclosureId}:${block.groupId}`
      }
      detailsAreRows
      chevronInline
      details={
        <NativeChatSubagentRows block={block} disclosureId={disclosureId} onOpen={onOpenSubagent} />
      }
    >
      <span className="whitespace-normal [overflow-wrap:anywhere]">
        {headline}{' '}
        <span className="inline-block max-w-full align-top tabular-nums">
          {colorPhrases(`· ${summary}`, [
            [needsYou ? verdict : null, 'text-agent-question-text'],
            [failed, 'text-destructive']
          ])}
        </span>
        {clockStartedAt !== null ? (
          <span className="hidden tabular-nums @sm/event-row:inline">
            {' · '}
            <SubagentElapsed
              startedAt={clockStartedAt}
              settledAt={header.settledAt}
              counting={working}
            />
          </span>
        ) : null}
        {header.tokens !== null ? (
          <span className="hidden tabular-nums @md/event-row:inline">{` · ${header.tokens}`}</span>
        ) : null}
      </span>
    </NativeChatEventRow>
  )
}

// Memoized: the fold redraws when a wait starts or ends, and its other rows must not.
const NativeChatSubagentRows = memo(function NativeChatSubagentRows({
  block,
  disclosureId,
  onOpen
}: {
  block: NativeChatSubagentGroupBlock
  disclosureId?: string
  onOpen?: (agentId: string) => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      {block.agents.map((agent) => (
        <NativeChatSubagentRow
          key={agent.id}
          agent={agent}
          listed={block.agents.length > 1}
          disclosureKey={
            disclosureId === undefined
              ? undefined
              : `subagent:${disclosureId}:${block.groupId}:${agent.id}`
          }
          onOpen={onOpen}
        />
      ))}
    </div>
  )
})
