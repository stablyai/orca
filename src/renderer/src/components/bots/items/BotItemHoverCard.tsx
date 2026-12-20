// Hover card content for right-panel Items list rows: interactive question answering for Needs you
// rows, and full title plus a 3-line clamped description (or wait details) for all other rows.
import { LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemDescriptionSnippet } from '../../../../../shared/bots/bot-item-description-snippet'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemQuestionLine,
  type BotItemDecision,
  type BotItemQuickReply
} from '../../../../../shared/bots/bot-item-ask'
import { orderedReplies } from './BotItemQuickReplyRows'
import { useBotItemHoverQuestion } from './use-bot-item-hover-question'
import type { BotItemWaitingCard } from './bot-item-waiting-card'

const TITLE_CLASS = 'text-xs leading-4 font-semibold text-foreground'
const DESC_CLASS = 'mt-[5px] line-clamp-3 text-[11.5px] leading-[15.5px] text-muted-foreground'
const QUESTION_HEAD_CLASS = 'mt-2 flex items-start justify-between gap-2'
const QUESTION_TEXT_CLASS =
  'min-w-0 flex-1 text-[11px] leading-[15px] font-normal text-muted-foreground'
const STEP_META_CLASS =
  'shrink-0 whitespace-nowrap text-[10.5px] leading-[15px] tabular-nums text-muted-foreground'
const OPTIONS_LIST_CLASS = 'mt-2 -mx-1.5 flex flex-col gap-[5px]'
const OPTION_ROW_CLASS =
  'flex w-full items-start gap-2 rounded-md px-1.5 py-1.5 text-left text-[11.5px] leading-[15.5px] text-foreground transition-[background-color,opacity] duration-[90ms] outline-none'
const RECOMMENDED_ROW_CLASS =
  'bg-[color-mix(in_srgb,var(--muted)_82%,transparent)] enabled:hover:bg-foreground/10 enabled:focus-visible:bg-foreground/10 dark:enabled:hover:bg-[color-mix(in_srgb,var(--muted)_68%,var(--accent))] dark:enabled:focus-visible:bg-[color-mix(in_srgb,var(--muted)_68%,var(--accent))]'
const PLAIN_ROW_CLASS =
  'bg-transparent enabled:hover:bg-foreground/8 enabled:focus-visible:bg-foreground/8'

export function botItemHoverSnippet(item: BotItem): string {
  return (
    item.descriptionSnippet ?? (item.description ? botItemDescriptionSnippet(item.description) : '')
  )
}

export function BotItemHoverCard({
  bot,
  item,
  question,
  waitingCard,
  wait,
  offline = false,
  onOpen,
  onClose
}: {
  bot?: Bot
  item: BotItem
  question: NonNullable<BotItem['question']> | null
  waitingCard: BotItemWaitingCard | null
  wait: NonNullable<BotItem['wait']> | null
  offline?: boolean
  onOpen: () => void
  onClose: () => void
}): React.JSX.Element {
  if (question) {
    return bot ? (
      <InteractiveQuestionCard
        bot={bot}
        item={item}
        question={question}
        offline={offline}
        onOpen={onOpen}
        onClose={onClose}
      />
    ) : (
      <QuestionCardView
        title={item.title}
        question={question}
        stepIndex={0}
        disabled
        sending={false}
        activeLabel={null}
        onPick={() => {}}
        onOpen={() => {
          onClose()
          onOpen()
        }}
      />
    )
  }
  if (waitingCard) {
    return (
      <>
        <p className={TITLE_CLASS}>{item.title}</p>
        <p className="mt-1.5 text-[11.5px] leading-[15.5px] font-medium text-foreground">
          {waitingCard.heading}
        </p>
        {waitingCard.note ? <p className={DESC_CLASS}>{waitingCard.note}</p> : null}
      </>
    )
  }
  if (wait) {
    return (
      <>
        <p className={TITLE_CLASS}>{item.title}</p>
        <p className={DESC_CLASS}>{wait.text}</p>
      </>
    )
  }
  const snippet = botItemHoverSnippet(item)
  return (
    <>
      <p className={TITLE_CLASS}>{item.title}</p>
      {snippet ? <p className={DESC_CLASS}>{snippet}</p> : null}
    </>
  )
}

function InteractiveQuestionCard({
  bot,
  item,
  question,
  offline,
  onOpen,
  onClose
}: {
  bot: Bot
  item: BotItem
  question: NonNullable<BotItem['question']>
  offline: boolean
  onOpen: () => void
  onClose: () => void
}): React.JSX.Element {
  const { openStep, disabled, sending, activeLabel, stepsRef, handlePick, handleOpen } =
    useBotItemHoverQuestion({ bot, item, question, offline, onOpen, onClose })
  return (
    <QuestionCardView
      title={item.title}
      question={question}
      stepIndex={openStep}
      disabled={disabled}
      sending={sending}
      activeLabel={activeLabel}
      stepsRef={stepsRef}
      onPick={handlePick}
      onOpen={handleOpen}
    />
  )
}

function QuestionCardView({
  title,
  question,
  stepIndex,
  disabled,
  sending,
  activeLabel,
  stepsRef,
  onPick,
  onOpen
}: {
  title: string
  question: NonNullable<BotItem['question']>
  stepIndex: number
  disabled: boolean
  sending: boolean
  activeLabel: string | null
  stepsRef?: React.RefObject<HTMLDivElement | null>
  onPick: (stepIndex: number, reply: BotItemQuickReply, keyboard: boolean) => void
  onOpen: () => void
}): React.JSX.Element {
  const decisions = question.decisions ?? []
  if (decisions.length === 0) {
    const prompt = question.gist || botItemQuestionLine(question.text)
    return (
      <>
        <p className={TITLE_CLASS}>{title}</p>
        {prompt ? (
          <button
            type="button"
            className={cn(
              QUESTION_TEXT_CLASS,
              'mt-2 block w-full cursor-pointer rounded-sm text-left hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none'
            )}
            onClick={onOpen}
          >
            {prompt}
          </button>
        ) : null}
      </>
    )
  }

  if (decisions.length === 1) {
    return (
      <>
        <p className={TITLE_CLASS}>{title}</p>
        <DecisionStep
          decision={decisions[0]!}
          stepIndex={0}
          total={1}
          active
          disabled={disabled}
          sending={sending}
          activeLabel={activeLabel}
          onPick={onPick}
          onOpen={onOpen}
        />
      </>
    )
  }

  // Stack every step in one CSS grid cell so the card height is always the tallest step's height
  // and never jumps when advancing between questions.
  return (
    <>
      <p className={TITLE_CLASS}>{title}</p>
      <div ref={stepsRef} className="grid" data-bot-item-hover-steps="">
        {decisions.map((decision, index) => {
          const active = index === stepIndex
          return (
            <div
              key={decision.question}
              aria-hidden={!active || undefined}
              data-step-active={active ? 'true' : 'false'}
              className={cn(
                'col-start-1 row-start-1',
                !active && 'pointer-events-none invisible select-none'
              )}
            >
              <DecisionStep
                decision={decision}
                stepIndex={index}
                total={decisions.length}
                active={active}
                disabled={disabled}
                sending={sending}
                activeLabel={active ? activeLabel : null}
                onPick={onPick}
                onOpen={onOpen}
              />
            </div>
          )
        })}
      </div>
    </>
  )
}

function DecisionStep({
  decision,
  stepIndex,
  total,
  active,
  disabled,
  sending,
  activeLabel,
  onPick,
  onOpen
}: {
  decision: BotItemDecision
  stepIndex: number
  total: number
  active: boolean
  disabled: boolean
  sending: boolean
  activeLabel: string | null
  onPick: (stepIndex: number, reply: BotItemQuickReply, keyboard: boolean) => void
  onOpen: () => void
}): React.JSX.Element {
  const prompt = botItemQuestionLine(decision.question)
  const canPickOptions = decision.replies.length > 0 && !decision.multi
  const counter =
    total > 1 ? (
      <span className={STEP_META_CLASS} data-bot-item-hover-step="">
        {stepIndex + 1}/{total}
      </span>
    ) : null

  if (!canPickOptions) {
    return (
      <div className={QUESTION_HEAD_CLASS}>
        {active ? (
          <button
            type="button"
            className={cn(
              QUESTION_TEXT_CLASS,
              'cursor-pointer rounded-sm text-left hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none'
            )}
            onClick={onOpen}
          >
            {prompt}
          </button>
        ) : (
          <p className={QUESTION_TEXT_CLASS}>{prompt}</p>
        )}
        {counter}
      </div>
    )
  }

  const replies = orderedReplies(decision.replies)
  return (
    <>
      <div className={QUESTION_HEAD_CLASS}>
        <p className={QUESTION_TEXT_CLASS}>{prompt}</p>
        {counter}
      </div>
      <div
        className={OPTIONS_LIST_CLASS}
        role={active ? 'group' : undefined}
        aria-label={active ? prompt : undefined}
      >
        {replies.map((reply) => {
          const picked = activeLabel === reply.label
          const isSendingThis = sending && picked
          const isDimmed = sending && !isSendingThis
          const rowClass = cn(
            OPTION_ROW_CLASS,
            reply.recommended ? RECOMMENDED_ROW_CLASS : PLAIN_ROW_CLASS,
            active && !disabled ? 'cursor-pointer' : 'cursor-default',
            picked && 'bg-accent',
            isDimmed && 'opacity-45'
          )
          if (!active) {
            return (
              <div key={reply.label} className={rowClass}>
                <span className="block min-w-0 flex-1 [overflow-wrap:anywhere]">{reply.label}</span>
              </div>
            )
          }
          return (
            <button
              key={reply.label}
              type="button"
              disabled={disabled}
              className={rowClass}
              onClick={(event) => onPick(stepIndex, reply, event.detail === 0)}
            >
              <span className="block min-w-0 flex-1 [overflow-wrap:anywhere]">{reply.label}</span>
              {isSendingThis ? (
                <LoaderCircle
                  aria-hidden
                  className="mt-[1.5px] size-3 shrink-0 animate-spin text-muted-foreground"
                />
              ) : null}
            </button>
          )
        })}
      </div>
    </>
  )
}
