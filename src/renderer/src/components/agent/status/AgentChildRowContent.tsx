import React from 'react'
import type { AgentChildRowModel } from '../../../../../shared/agent-status/presentation/agent-child-row-model'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { StateIndicatorTooltipSide } from '@/components/agent/status/StateIndicatorTooltip'
import { agentChildRowText } from '@/lib/agent-status/presentation/agent-child-row-text'

type AgentChildRowContentProps = {
  row: AgentChildRowModel
  now: number
  /** Surface tone for the name and the detail; the words themselves are the row's. */
  leadClassName: string
  trailClassName: string
  separator: string
  lineClassName?: string
  /** Overrides the dot's hover label; null suppresses it for an existing tooltip. */
  dotTitle?: string | null
  tooltipSide?: StateIndicatorTooltipSide
  /** Name the whole line on hover, for surfaces that truncate it tightly. */
  lineTitle?: boolean
  /** A second hover line under the name, such as the agent's model. */
  lineTitleDetail?: string
  /** After the state dot, where rows of several kinds mix and each shows its kind's icon there. */
  icon?: React.ReactNode
  /** A kind label after the name, such as "Subagent" where rows of several kinds mix. */
  badge?: React.ReactNode
}

/** Keep sidebar-child and chat-strip state/name/detail rendering consistent. */
export const AgentChildRowContent = React.memo(function AgentChildRowContent({
  row,
  now,
  leadClassName,
  trailClassName,
  separator,
  lineClassName,
  dotTitle,
  tooltipSide,
  lineTitle = false,
  lineTitleDetail,
  icon,
  badge
}: AgentChildRowContentProps): React.JSX.Element {
  const t = useTranslate()
  const { lead, trail } = agentChildRowText(row, now, t)
  return (
    <>
      <AgentStateDot
        state={row.displayState}
        size="sm"
        title={dotTitle}
        tooltipSide={tooltipSide}
      />
      {icon}
      <span
        className={cn('min-w-0 flex-1 truncate', lineClassName)}
        title={
          lineTitle
            ? `${lead}${trail ? `${separator}${trail}` : ''}${lineTitleDetail ? `\n${lineTitleDetail}` : ''}`
            : undefined
        }
      >
        <span className={leadClassName}>{lead}</span>
        {badge}
        {trail ? (
          <span className={trailClassName}>
            {separator}
            {trail}
          </span>
        ) : null}
      </span>
    </>
  )
})
