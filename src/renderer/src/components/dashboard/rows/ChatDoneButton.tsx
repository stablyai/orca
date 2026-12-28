import type React from 'react'
import { CircleCheck, RotateCcw } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { agentRowDoneChatId } from './agent-row-done-chat'

const stop = (event: React.SyntheticEvent): void => event.stopPropagation()

/** Moves a row's chat in or out of Done. Takes its place in a `group/done-row` row on hover or focus. */
export function ChatDoneButton({
  done,
  label,
  onClick
}: {
  done: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  // Circled, since a bare check on these rows means the agent finished its turn.
  const Icon = done ? RotateCcw : CircleCheck
  return (
    // Not display:none, which would keep it from ever taking focus.
    <span className="pointer-events-none absolute flex shrink-0 opacity-0 group-focus-within/done-row:pointer-events-auto group-focus-within/done-row:static group-focus-within/done-row:opacity-100 group-hover/done-row:pointer-events-auto group-hover/done-row:static group-hover/done-row:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:static pointer-coarse:opacity-100">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
            aria-label={label}
            {...keepPaneFocusPressProps}
            onClick={(event) => {
              event.stopPropagation()
              onClick()
            }}
            onMouseDown={(event) => {
              keepPaneFocusPressProps.onMouseDown(event)
              event.stopPropagation()
            }}
            onPointerDown={stop}
            onKeyDown={stop}
          >
            <Icon className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

/** An open row's Done button; nothing for a row with no chat of its own to move. */
export function AgentRowDoneButton({
  agent,
  onSetDone
}: {
  agent: DashboardAgentRow
  onSetDone: ((sessionId: string, done: boolean) => void) | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const chatId = onSetDone ? agentRowDoneChatId(agent) : null
  return onSetDone && chatId ? (
    <ChatDoneButton
      done={false}
      label={t('threads.moveToDoneAndClose', 'Move to Done and close tab')}
      onClick={() => onSetDone(chatId, true)}
    />
  ) : null
}
