// Hover card content for right-panel Items list rows: interactive question answering for Needs you
// rows, and full title plus a 3-line clamped description (or wait details) for all other rows.
import { LoaderCircle, Star } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotItem } from '../../../../../../shared/bots/items/bot-items'
import {
  botItemQuestionLine,
  type BotItemDecision,
  type BotItemQuickReply
} from '../../../../../../shared/bots/items/bot-item-ask'
import {
  botItemWaitActiveWakeTexts,
  botItemWaitConsiderPlanned,
  botItemWaitStructuredLine,
  botItemWaitWakeLine
} from '#shared/bots/items/bot-item-wait-wake'
import { orderedReplies } from '../questions/BotItemQuickReplyRows'
import { useBotItemHoverQuestion } from '../questions/use-bot-item-hover-question'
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

export function BotItemHoverCard({
  bot,
  item,
  question,
  waitingCard,
  wait,
  onOpen,
  onClose
}: {
  bot: Bot
  item: BotItem
  question: NonNullable<BotItem['question']> | null
  waitingCard: BotItemWaitingCard | null
  wait: BotItem['wait']
  onOpen: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (question) {
    return (
      <QuestionCard bot={bot} item={item} question={question} onOpen={onOpen} onClose={onClose} />
    )
  }
  const structured = botItemWaitStructuredLine(wait, t)
  const planned = botItemWaitConsiderPlanned(item, t)
  if (waitingCard) {
    const wake =
      botItemWaitActiveWakeTexts(item, t, {
        excludeAutomation: waitingCard.automationRef
      }).join(' · ') || null
    return (
      <>
        <p className={TITLE_CLASS}>{item.title}</p>
        <p className="mt-1.5 text-[11.5px] leading-[15.5px] font-medium text-foreground">
          {waitingCard.heading}
        </p>
        {waitingCard.note ? <p className={DESC_CLASS}>{waitingCard.note}</p> : null}
        <WaitMeta structured={structured} wake={wake} planned={planned} />
      </>
    )
  }
  if (wait) {
    return (
      <>
        <p className={TITLE_CLASS}>{item.title}</p>
        <p className={DESC_CLASS}>{wait.text}</p>
        <WaitMeta structured={structured} wake={botItemWaitWakeLine(item, t)} planned={planned} />
      </>
    )
  }
  return (
    <>
      <p className={TITLE_CLASS}>{item.title}</p>
      {item.descriptionSnippet ? <p className={DESC_CLASS}>{item.descriptionSnippet}</p> : null}
    </>
  )
}

function WaitMeta({
  structured,
  wake,
  planned
}: {
  structured: string | null
  wake: string | null
  planned: string | null
}): React.JSX.Element | null {
  if (!structured && !wake && !planned) {
    return null
  }
  return (
    <>
      {structured ? (
        <p
          className="mt-1 text-[11px] leading-[15px] text-muted-foreground/90"
          data-bot-item-wait-structured=""
        >
          {structured}
        </p>
      ) : null}
      {wake ? (
        <p
          className="mt-0.5 text-[11px] leading-[15px] text-muted-foreground"
          data-bot-item-wait-wake=""
        >
          {wake}
        </p>
      ) : null}
      {planned ? (
        <p
          className="mt-0.5 text-[11px] leading-[15px] text-muted-foreground/80"
          data-bot-item-consider-planned=""
        >
          {planned}
        </p>
      ) : null}
    </>
  )
}

function QuestionCard({
  bot,
  item,
  question,
  onOpen,
  onClose
}: {
  bot: Bot
  item: BotItem
  question: NonNullable<BotItem['question']>
  onOpen: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const recommendedLabel = t('bots.items.ask.recommended', 'Recommended')
  const { openStep, disabled, sending, activeLabel, stepsRef, handlePick, handleOpen } =
    useBotItemHoverQuestion({ bot, item, question, onOpen, onClose })
  const decisions = question.decisions ?? []

  if (decisions.length === 0 || question.partiallyAnswered) {
    const prompt = question.gist || botItemQuestionLine(decisions[0]?.question ?? question.text)
    return (
      <>
        <p className={TITLE_CLASS}>{item.title}</p>
        {prompt ? (
          <button
            type="button"
            className={cn(
              QUESTION_TEXT_CLASS,
              'mt-2 block w-full cursor-pointer rounded-sm text-left hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none'
            )}
            onClick={handleOpen}
          >
            {prompt}
          </button>
        ) : null}
      </>
    )
  }

  // Stack every step in one CSS grid cell so card height stays invariant across steps.
  return (
    <>
      <p className={TITLE_CLASS}>{item.title}</p>
      <div ref={stepsRef} className="grid" data-bot-item-hover-steps="">
        {decisions.map((decision, index) => {
          const active = index === openStep
          return (
            <div
              key={decision.question}
              inert={!active}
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
                disabled={disabled}
                sending={active && sending}
                activeLabel={active ? activeLabel : null}
                recommendedLabel={recommendedLabel}
                onPick={handlePick}
                onOpen={handleOpen}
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
  disabled,
  sending,
  activeLabel,
  recommendedLabel,
  onPick,
  onOpen
}: {
  decision: BotItemDecision
  stepIndex: number
  total: number
  disabled: boolean
  sending: boolean
  activeLabel: string | null
  recommendedLabel: string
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
      <div className={OPTIONS_LIST_CLASS} role="group" aria-label={prompt}>
        {replies.map((reply) => {
          const picked = activeLabel === reply.label
          const isSendingThis = sending && picked
          const isDimmed = sending && !isSendingThis
          return (
            <button
              key={reply.label}
              type="button"
              disabled={disabled}
              className={cn(
                OPTION_ROW_CLASS,
                reply.recommended ? RECOMMENDED_ROW_CLASS : PLAIN_ROW_CLASS,
                disabled ? 'cursor-default' : 'cursor-pointer',
                picked && 'bg-accent',
                isDimmed && 'opacity-45'
              )}
              onClick={(event) => onPick(stepIndex, reply, event.detail === 0)}
            >
              <span className="block min-w-0 flex-1 [overflow-wrap:anywhere]">{reply.label}</span>
              {isSendingThis ? (
                <LoaderCircle
                  aria-hidden
                  className="mt-[1.5px] size-3 shrink-0 animate-spin text-muted-foreground"
                />
              ) : reply.recommended ? (
                <span title={recommendedLabel} className="flex h-[15.5px] shrink-0 items-center">
                  <Star
                    role="img"
                    aria-label={recommendedLabel}
                    className="size-[11px] fill-current text-theme-accent"
                  />
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
    </>
  )
}
