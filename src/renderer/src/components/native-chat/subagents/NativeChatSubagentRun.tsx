import { useContext, useId } from 'react'
import { isSidebarLabelTruncated } from '@/components/ui/truncated-sidebar-label'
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
  NativeChatSubagentGroupBlock,
  NativeChatSubagentState
} from '../../../../../shared/native-chat/native-chat-types'
import { formatNativeChatDuration } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../markdown/code/NativeChatCodeBlock'
import { useNativeChatDisclosure } from '../messages/disclosure/native-chat-disclosure-store'
import { NativeChatEventDetails } from '../messages/events/NativeChatEventRow'
import { NativeChatTimelineRightSlot } from '../messages/events/native-chat-timeline-row'
import { NativeChatToolRunWindowContext } from '../tools/runs/native-chat-tool-run-window-context'
import { NativeChatWaitingAgent } from './native-chat-subagent-sheet-context'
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

const LINE_CLASS =
  'group/timeline-row @container/subagent-line flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md text-left font-sans text-sm leading-relaxed text-chat-foreground-faint'

/** A row that is only words: it opens its details in place or, with none, the subagent itself. */
function NativeChatSubagentLine({
  children,
  details,
  footer,
  detailsAreRows = false,
  disclosureKey,
  onOpen
}: {
  children: React.ReactNode
  details: React.ReactNode
  footer?: React.ReactNode
  detailsAreRows?: boolean
  disclosureKey?: string
  onOpen?: () => void
}): React.JSX.Element {
  const { open, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const detailsId = useId()
  const toggles = details !== null
  if (!toggles && !onOpen) {
    return <div className={LINE_CLASS}>{children}</div>
  }
  // Find searches drawn text, so folded details are drawn while it has a query.
  const shown = toggles && (open || findActive)
  return (
    <div>
      <button
        type="button"
        aria-expanded={toggles ? shown : undefined}
        aria-controls={shown ? detailsId : undefined}
        onClick={toggles ? () => setOpen(!open) : onOpen}
        className={cn(
          LINE_CLASS,
          'transition-colors hover:text-chat-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
        )}
      >
        {children}
        {toggles ? (
          <NativeChatTimelineRightSlot
            kind="chevron"
            open={shown}
            className="ms-0 -ml-0.5 size-3.5"
          />
        ) : null}
      </button>
      {shown ? (
        <NativeChatEventDetails
          id={detailsId}
          clamp
          findActive={findActive}
          rows={detailsAreRows}
          flush
          footer={footer}
        >
          {details}
        </NativeChatEventDetails>
      ) : null}
    </div>
  )
}

/** The state a row says after its name; a finished or idle subagent says none. */
function SubagentStateWord({
  state,
  waiting
}: {
  state: NativeChatSubagentState
  waiting: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (waiting) {
    return (
      <span className="shrink-0 text-agent-question-text">
        {t('components.native-chat.subagents.needsYou', 'Needs you')}
      </span>
    )
  }
  if (state === 'completed' || state === 'idle') {
    return null
  }
  return (
    <span className={cn('shrink-0', state === 'failed' && 'text-destructive')}>
      {sayNativeChatSubagentStateHeading(state)}
    </span>
  )
}

/** One subagent: "Subagent", its name and its state. Opens to what it is doing or its result. */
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
  const waiting = useContext(NativeChatWaitingAgent) === agent.id
  const details = subagentDetails(agent, t)
  const name = subagentGivenName(agent.label)
  const hasWords = Boolean(details?.text || details?.result)
  return (
    <NativeChatSubagentLine
      disclosureKey={disclosureKey}
      onOpen={onOpen ? () => onOpen(agent.id) : undefined}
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
      footer={
        details?.facts || onOpen ? (
          <div
            className={cn(
              'flex flex-wrap gap-x-3 text-xs text-chat-foreground-faint',
              hasWords && 'mt-1.5'
            )}
          >
            {details?.facts}
            {onOpen ? (
              <button
                type="button"
                aria-label={t(
                  'components.native-chat.backgroundTasks.openAgent',
                  'Open {{value0}}',
                  {
                    value0: agent.label
                  }
                )}
                onClick={() => onOpen(agent.id)}
                className="ml-auto rounded-sm font-medium text-chat-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('components.native-chat.importDone.open', 'Open')}
              </button>
            ) : null}
          </div>
        ) : null
      }
    >
      {listed && name === agent.label.trim() ? null : (
        <span className="shrink-0">
          {t('components.native-chat.subagents.unnamed', 'Subagent')}
        </span>
      )}
      {/* Spaces a flex row never draws, so the words stay apart when read aloud. */}{' '}
      {name ? (
        <span
          className="min-w-0 truncate text-chat-foreground"
          // Measured on hover only, so a name repeats in a tooltip just when it is cut short.
          onPointerEnter={(event) => {
            event.currentTarget.title = isSidebarLabelTruncated(event.currentTarget) ? name : ''
          }}
        >
          {name}
        </span>
      ) : null}{' '}
      <SubagentStateWord state={normalizeSubagentState(agent.state)} waiting={waiting} />
    </NativeChatSubagentLine>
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
  const waitingAgent = useContext(NativeChatWaitingAgent)
  const header = nativeChatSubagentGroupHeader(block.agents, sayNativeChatSubagentGroupWith(t))
  if (header.total === 0) {
    return null
  }
  if (header.total === 1) {
    // One row either way, and its name says more than "1 subagent".
    return (
      <NativeChatSubagentRows block={block} disclosureId={disclosureId} onOpen={onOpenSubagent} />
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
  const needsYou = block.agents.some((agent) => agent.id === waitingAgent)
  const failed = (alertState ?? header.verdictState) === 'failed' ? (alert ?? verdict) : ''
  const failedAt = failed ? summary.lastIndexOf(failed) : summary.length
  return (
    // Closed until the reader opens it: a turn can start many subagents, and the reply matters more.
    <NativeChatSubagentLine
      disclosureKey={
        disclosureId === undefined ? undefined : `subagent-roster:${disclosureId}:${block.groupId}`
      }
      detailsAreRows
      details={
        <NativeChatSubagentRows block={block} disclosureId={disclosureId} onOpen={onOpenSubagent} />
      }
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {headline}{' '}
        <span className="inline-block max-w-full align-top tabular-nums">
          {`· ${summary.slice(0, failedAt)}`}
          {failed ? <span className="text-destructive">{failed}</span> : null}
          {summary.slice(failedAt + failed.length)}
        </span>
        {clockStartedAt !== null ? (
          <span className="hidden tabular-nums @sm/subagent-line:inline">
            {' · '}
            <SubagentElapsed
              startedAt={clockStartedAt}
              settledAt={header.settledAt}
              counting={working}
            />
          </span>
        ) : null}
        {header.tokens !== null ? (
          <span className="hidden tabular-nums @md/subagent-line:inline">{` · ${header.tokens}`}</span>
        ) : null}
      </span>{' '}
      {needsYou ? <SubagentStateWord state="working" waiting /> : null}
    </NativeChatSubagentLine>
  )
}

function NativeChatSubagentRows({
  block,
  disclosureId,
  onOpen
}: {
  block: NativeChatSubagentGroupBlock
  disclosureId?: string
  onOpen?: (agentId: string) => void
}): React.JSX.Element {
  return (
    <div className="flex flex-col">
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
}
