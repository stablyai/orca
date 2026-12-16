import { Fragment } from 'react'
import { Bot } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { nativeChatSubagentGroupHeader } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-group-header'
import { formatContextTokenCount } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { normalizeSubagentState } from '../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import {
  subagentEntryDetail,
  subagentEntryRunsOn,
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
import { NativeChatEventOpenButton } from '../messages/events/NativeChatEventOpenButton'
import {
  sayNativeChatSubagentGroupTranslated as say,
  sayNativeChatSubagentGroupWith
} from './native-chat-subagent-group-words-text'
import { sayNativeChatSessionOptionTranslated as sayOption } from '../session/options/controls/native-chat-session-option-labels-text'

const DEFAULT_SUBAGENT_ICON = <Bot aria-hidden className="size-3.5" />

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

function subagentFacts(agent: NativeChatSubagentEntry, t: Translate): string {
  return [
    subagentRoleLabel(agent.agentType, t),
    subagentEntryRunsOn(agent, sayOption),
    typeof agent.tokens === 'number'
      ? say('tokens', { value0: formatContextTokenCount(agent.tokens) })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
}

function subagentDetails(agent: NativeChatSubagentEntry, t: Translate) {
  const working = normalizeSubagentState(agent.state) === 'working'
  const text = working ? subagentEntryDetail(agent) : null
  const result = working ? null : agent.lastMessage?.trim()
  const facts = subagentFacts(agent, t)
  return text || result || facts ? { text, result, facts } : null
}

function SubagentDetailContent({
  text,
  result,
  facts,
  resultEntryId
}: NonNullable<ReturnType<typeof subagentDetails>> & { resultEntryId?: string }) {
  return (
    <>
      {text ? <p>{text}</p> : null}
      {result ? (
        <NativeChatMarkdown
          data-native-chat-find-entry={resultEntryId}
          data-native-chat-message-id={resultEntryId}
          content={result}
          variant="document"
          renderCodeBlock={NativeChatCodeBlock}
          className="text-sm"
        />
      ) : null}
      {facts ? <p className="text-xs text-chat-foreground-faint">{facts}</p> : null}
    </>
  )
}

export function NativeChatSubagentDetails({
  agent,
  resultEntryId
}: {
  agent: NativeChatSubagentEntry
  resultEntryId?: string
}) {
  const details = subagentDetails(agent, useTranslate())
  return details ? <SubagentDetailContent {...details} resultEntryId={resultEntryId} /> : null
}

/** One subagent as a status row: the agent mark with a static working dot while it works and a red ✕
 *  when it failed, its name, then its open icon. Opens to what it is doing or its result. */
function NativeChatSubagentRow({
  agent,
  icon,
  disclosureKey,
  onOpen,
  renderDetails
}: {
  agent: NativeChatSubagentEntry
  icon: React.ReactNode
  disclosureKey?: string
  onOpen?: (agentId: string) => void
  renderDetails?: (agentId: string) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const state = normalizeSubagentState(agent.state)
  const details = subagentDetails(agent, t)
  return (
    <NativeChatEventRow
      icon={icon}
      badge={state === 'working' ? 'running' : state === 'failed' ? 'failed' : null}
      staticWorkingBadge
      label={agent.label}
      action={
        onOpen ? (
          <NativeChatEventOpenButton
            name={t('components.native-chat.backgroundTasks.openAgent', 'Open {{value0}}', {
              value0: agent.label
            })}
            onOpen={() => onOpen(agent.id)}
          />
        ) : null
      }
      timestamp={agent.startedAt ?? null}
      disclosureKey={disclosureKey}
      details={
        renderDetails?.(agent.id) ?? (details ? <SubagentDetailContent {...details} /> : null)
      }
    >
      <span className="text-chat-foreground">{agent.label}</span>
    </NativeChatEventRow>
  )
}

/** A turn's subagents under one summary row, one row each once opened; a lone subagent is its own row.
 *  Trust journal child states: children outlive their spawning turn, and only host/provider
 *  settlement proves lost contact. */
export function NativeChatSubagentRun({
  block,
  icon = DEFAULT_SUBAGENT_ICON,
  disclosureId,
  onOpenSubagent,
  renderDetails,
  renderChildren
}: {
  block: NativeChatSubagentGroupBlock
  icon?: React.ReactNode
  /** Remembers the reader's open/closed choice past this row's lifetime. */
  disclosureId?: string
  onOpenSubagent?: (agentId: string) => void
  renderDetails?: (agentId: string) => React.ReactNode
  renderChildren?: (agentId: string) => React.ReactNode
}): React.JSX.Element | null {
  // `t` changes with the UI language and its catalogs, so the derived words follow them.
  const t = useTranslate()
  const header = nativeChatSubagentGroupHeader(block.agents, sayNativeChatSubagentGroupWith(t))
  if (header.total === 0) {
    return null
  }
  if (header.total === 1) {
    // One row either way, and its name says more than "1 subagent".
    return (
      <NativeChatSubagentRows
        block={block}
        icon={icon}
        disclosureId={disclosureId}
        onOpen={onOpenSubagent}
        renderDetails={renderDetails}
        renderChildren={renderChildren}
      />
    )
  }
  const { working, headline, verdict, alertState, alert, clockStartedAt } = header
  const summary =
    alert === null
      ? verdict
      : t('components.native-chat.subagents.summaryWithAlert', '{{verdict}} +{{alert}}', {
          verdict,
          alert
        })
  return (
    // Closed until the reader opens it: a turn can start many subagents, and the reply matters more.
    <NativeChatEventRow
      icon={icon}
      badge={
        working ? 'running' : (alertState ?? header.verdictState) === 'failed' ? 'failed' : null
      }
      staticWorkingBadge
      label={[headline, summary, header.tokens].filter(Boolean).join(', ')}
      disclosureKey={
        disclosureId === undefined ? undefined : `subagent-roster:${disclosureId}:${block.groupId}`
      }
      detailsAreRows
      chevronInline
      details={
        <NativeChatSubagentRows
          block={block}
          icon={icon}
          disclosureId={disclosureId}
          onOpen={onOpenSubagent}
          renderDetails={renderDetails}
          renderChildren={renderChildren}
        />
      }
    >
      <span className="whitespace-normal [overflow-wrap:anywhere]">
        <span className="text-chat-foreground">{headline}</span>{' '}
        <span className="inline-block max-w-full align-top tabular-nums">{`· ${summary}`}</span>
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

function NativeChatSubagentRows({
  block,
  icon,
  disclosureId,
  onOpen,
  renderDetails,
  renderChildren
}: {
  block: NativeChatSubagentGroupBlock
  icon: React.ReactNode
  disclosureId?: string
  onOpen?: (agentId: string) => void
  renderDetails?: (agentId: string) => React.ReactNode
  renderChildren?: (agentId: string) => React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      {block.agents.map((agent) => (
        <Fragment key={agent.id}>
          <NativeChatSubagentRow
            agent={agent}
            icon={icon}
            disclosureKey={
              disclosureId === undefined
                ? undefined
                : `subagent:${disclosureId}:${block.groupId}:${agent.id}`
            }
            onOpen={onOpen}
            renderDetails={renderDetails}
          />
          {renderChildren?.(agent.id)}
        </Fragment>
      ))}
    </div>
  )
}
