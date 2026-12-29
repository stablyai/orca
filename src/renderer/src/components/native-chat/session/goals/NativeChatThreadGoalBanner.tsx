import { useId, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Goal, Pause, Play, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatComposerTabStrip } from '../../composer/controls/NativeChatComposerTabStrip'
import type { AgentSessionGoalDisplay } from '../../../../../../shared/agent-session/thread-goals/agent-session-goal-check-display'
import {
  agentSessionThreadGoalElapsedSeconds,
  agentSessionThreadGoalOfferedStatusChange
} from '../../../../../../shared/agent-session/thread-goals/agent-session-thread-goal'
import type { AgentSessionThreadGoalChange } from '../../../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { formatAgentSessionThreadGoalElapsed } from '../../../../../../shared/agent-session/view/agent-session-thread-goal-presentation'
import { keepFocusOnPress } from '../../viewport/scroll/native-chat-floating-button'
import { NativeChatThreadGoalDetails, type ThreadGoalTab } from './NativeChatThreadGoalDetails'
import { nativeChatThreadGoalStatusLabel } from './native-chat-thread-goal-presentation'
import { useThreadGoalEscape } from './use-thread-goal-escape'

function GoalAction(props: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={props.onClick}
        >
          {props.children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {props.label}
      </TooltipContent>
    </Tooltip>
  )
}

/** One status line above the composer; opening it shows the latest check, or the goal while there is none. */
export function NativeChatThreadGoalBanner(props: {
  goal: AgentSessionGoalDisplay
  objectiveContent?: React.ReactNode
  pending: boolean
  /** False where only the agent's own `/goal` changes the goal, which has no pause. */
  hostChanges: boolean
  /** The agent's own `/goal` resumes a paused goal. */
  agentResumes?: boolean
  /** The composer cannot admit another message or the session is working. */
  sendUnavailable: boolean
  /** The host may take no turn now: Resume, and a clear that enters a turn, are held. */
  startsHeld?: boolean
  isVisible: boolean
  /** The session's running turn, or null when idle; goal time accrues only while one runs. */
  runningTurn: { startedAt: number | null } | null
  onChange: (change: AgentSessionThreadGoalChange) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { goal, onChange } = props
  const [expanded, setExpanded] = useState(false)
  const [tab, setTab] = useState<ThreadGoalTab>('original')
  const detailsId = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)
  useThreadGoalEscape(expanded, toggleRef, () => setExpanded(false))
  const { runningTurn } = props
  const now = useNow(1_000, props.isVisible && goal.status === 'active' && runningTurn !== null)
  const label = nativeChatThreadGoalStatusLabel(goal.status, runningTurn !== null, t)
  const statusChange = agentSessionThreadGoalOfferedStatusChange(goal.status, {
    hostChanges: props.hostChanges,
    agentResumes: props.agentResumes === true
  })
  // An agent-owned change is a message that must enter a fresh turn, like a composer send.
  const agentCommandUnavailable =
    !props.hostChanges && (props.sendUnavailable || props.startsHeld === true)
  if (label === null) {
    return null
  }
  const elapsed = formatAgentSessionThreadGoalElapsed(
    agentSessionThreadGoalElapsedSeconds(goal, now, runningTurn)
  )
  const alert = goal.status !== 'active' && goal.status !== 'paused'
  const toggle = (): void => {
    // Chosen on opening only, so a check that arrives later never replaces the goal being read.
    if (!expanded) {
      setTab(goal.lastCheck ? 'check' : 'original')
    }
    setExpanded(!expanded)
  }
  return (
    <NativeChatComposerTabStrip layout="stack" data-native-chat-thread-goal={goal.status}>
      <div
        className={cn(
          'flex min-h-8 items-center gap-1 px-1.5 py-1',
          expanded && '@max-[17rem]/composer-tray-stack:flex-wrap'
        )}
      >
        <button
          ref={toggleRef}
          type="button"
          className={cn(
            'flex min-h-6 min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-2 rounded-md px-1.5 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            expanded && '@max-[17rem]/composer-tray-stack:basis-full'
          )}
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          onMouseDown={keepFocusOnPress}
          onClick={toggle}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Goal aria-hidden className="size-3.5 shrink-0" />
            <span className={cn('font-medium', alert ? 'text-chat-warning' : 'text-foreground')}>
              {label}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="tabular-nums">
              {elapsed}
              {goal.checks
                ? ` • ${t('components.native-chat.goal.checks', '{{count}} checks', {
                    count: goal.checks,
                    defaultValue_one: '{{count}} check'
                  })}`
                : null}
            </span>
            {expanded ? (
              <ChevronUp aria-hidden className="size-3 shrink-0" />
            ) : (
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            )}
          </span>
        </button>
        {expanded ? (
          <GoalAction
            label={t('components.native-chat.goal.clear', 'Clear goal')}
            disabled={agentCommandUnavailable}
            onClick={() => onChange({ kind: 'clear' })}
          >
            <Trash2 className="size-3.5" />
          </GoalAction>
        ) : null}
        {statusChange === 'paused' ? (
          <GoalAction
            label={t('components.native-chat.goal.pause', 'Pause goal')}
            disabled={false}
            onClick={() => onChange({ kind: 'status', status: 'paused' })}
          >
            <Pause className="size-3.5" />
          </GoalAction>
        ) : statusChange === 'active' ? (
          <GoalAction
            label={t('components.native-chat.goal.resume', 'Resume goal')}
            disabled={props.startsHeld === true || agentCommandUnavailable}
            onClick={() => onChange({ kind: 'status', status: 'active' })}
          >
            <Play className="size-3.5" />
          </GoalAction>
        ) : null}
      </div>
      <Collapse open={expanded} id={detailsId}>
        <NativeChatThreadGoalDetails
          lastCheck={goal.lastCheck}
          objective={props.objectiveContent ?? goal.objective}
          tab={tab}
          onTabChange={setTab}
        />
      </Collapse>
    </NativeChatComposerTabStrip>
  )
}
