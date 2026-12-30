// An agent's question from `orca question add`: a row that opens a card with its context and options.
import React, { useRef } from 'react'
import { CircleHelp, Star } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotItemMarkdown } from '@/components/bots/items/BotItemMarkdown'
import {
  QUICK_REPLY_ROW,
  QUICK_REPLY_SLOT,
  QuickReplyKey
} from '@/components/bots/items/questions/BotItemQuickReplyKey'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxRow } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'

type QuestionEntry = Extract<ActivityInboxEntry, { kind: 'question' }>

export function QuestionEntryRow({
  entry,
  isFirst,
  selected,
  popoverOpen,
  onPopoverOpenChange,
  onOpened,
  onClosePopover,
  onOpenThread
}: {
  entry: QuestionEntry
  isFirst?: boolean
  selected: boolean
  popoverOpen: boolean
  onPopoverOpenChange?: (key: string, open: boolean, restoreFocus?: boolean) => void
  onOpened: (entry: ActivityInboxEntry) => void
  onClosePopover?: () => void
  onOpenThread: (thread: AgentPaneThread) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { question, thread, where } = entry
  const { ask } = question
  const decision = ask.questions[0]
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const controls = useActivityInboxRowControls(entry)
  const agentLabel = formatAgentTypeLabel(question.agentType)
  const setOpen = (open: boolean): void => onPopoverOpenChange?.(entry.key, open, !open)
  return (
    <Popover open={popoverOpen} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <ActivityInboxRow
          ref={anchorRef}
          rowKey={entry.key}
          isFirst={isFirst}
          {...controls}
          avatar={<AgentTypeIcon agentType={question.agentType} size={14} />}
          title={decision.prompt}
          timestamp={question.at}
          line={ask.context ? markdownPlainText(ask.context) : null}
          contextIcon={<CircleHelp className="size-3" aria-hidden />}
          context={[agentLabel, where].filter(Boolean).join(' · ')}
          selected={selected}
          popupExpanded={popoverOpen}
          onOpen={() => {
            onOpened(entry)
            setOpen(!popoverOpen)
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        tone="panel"
        side="right"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        aria-label={decision.prompt}
        // The row toggles the card itself; closing here first would reopen it on the same click.
        onPointerDownOutside={(event) => {
          if (event.target instanceof Node && anchorRef.current?.contains(event.target)) {
            event.preventDefault()
          }
        }}
        className="w-[min(480px,var(--radix-popover-content-available-width,480px))]"
      >
        <div className="flex flex-col gap-3 p-4">
          <p className="text-[13px] font-semibold leading-[19px] text-foreground">
            {decision.prompt}
          </p>
          {ask.context ? <BotItemMarkdown text={ask.context} /> : null}
          {decision.options.length > 0 ? (
            <ol className="flex flex-col gap-0.5">
              {decision.options.map((option, index) => (
                <li key={option.label} className={`${QUICK_REPLY_ROW} items-start py-[7.5px]`}>
                  <span className={QUICK_REPLY_SLOT}>
                    <QuickReplyKey label={String(index + 1)} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-foreground">{option.label}</span>
                    {option.detail ? (
                      <span className="block break-words text-xs text-muted-foreground">
                        {option.detail}
                      </span>
                    ) : null}
                  </span>
                  {decision.recommended === index ? (
                    <span
                      title={t('bots.items.ask.suggested', 'Suggested')}
                      className={QUICK_REPLY_SLOT}
                    >
                      <Star
                        role="img"
                        aria-label={t('bots.items.ask.suggested', 'Suggested')}
                        className="size-3.5 fill-current text-theme-accent"
                      />
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {thread ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => {
                // Focus goes to the agent, not back to the row.
                onClosePopover?.()
                onOpenThread(thread)
              }}
            >
              {t('activityInbox.questionGoToAgent', 'Go to {{agent}}', { agent: agentLabel })}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
