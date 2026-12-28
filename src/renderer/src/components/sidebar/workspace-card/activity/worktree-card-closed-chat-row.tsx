import React, { useCallback, useRef, useState } from 'react'
import { CircleCheck, CircleSlash, X } from 'lucide-react'
import { toast } from 'sonner'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ForkMarkedName } from '@/components/native-chat/fork/ForkMarkedName'
import { forkMarkedNameText } from '@/components/native-chat/fork/fork-marked-name-text'
import { ChatDoneButton } from '@/components/dashboard/rows/ChatDoneButton'
import { reopenClosedChatTab } from '@/components/terminal/tab-lifecycle/reopen-closed-chat-tab'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredSessionOpenFeedback } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { useStructuredChatNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { removeClosedStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-remove-closed'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { AgentSessionClosedChat } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { SetCardChatDone } from './use-card-chat-done'
import { ClosedChatMenu } from './worktree-card-closed-chat-menu'

type ClosedChatRowProps = {
  worktreeId: string
  executionHostId: ExecutionHostId
  chat: AgentSessionClosedChat
  /** Matches the detailed rows' metrics instead of the compact ones. */
  detailed: boolean
  onSetDone: SetCardChatDone | undefined
}

const stop = (event: React.SyntheticEvent): void => event.stopPropagation()

/** Worded as the time column of the rows it sits among: "8m" compact, "8m ago" detailed. */
function movedTimeLabel(
  at: number,
  now: number,
  locale: string,
  detailed: boolean,
  t: Translate
): string {
  const duration = formatUiShortTimeAgo(at, locale, now)
  if (!detailed) {
    return duration
  }
  return now - at < 60_000
    ? t('auto.components.dashboard.DashboardAgentRow.justNow', 'just now')
    : t('auto.components.dashboard.DashboardAgentRow.timeAgo', '{{duration}} ago', { duration })
}

function useReopenClosedChat(
  worktreeId: string,
  executionHostId: ExecutionHostId,
  chat: AgentSessionClosedChat
): { opening: boolean; open: () => void } {
  const inFlight = useRef(false)
  const [opening, setOpening] = useState(false)
  const open = useCallback(() => {
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    setOpening(true)
    void reopenClosedChatTab(worktreeId, {
      sessionId: chat.sessionId,
      agent: chat.agent,
      executionHostId
    })
      .then((outcome) => {
        // `failed` already told the user; `superseded` means they moved on.
        if (outcome === 'gone') {
          structuredSessionOpenFeedback.gone()
        }
      })
      .finally(() => {
        inFlight.current = false
        setOpening(false)
      })
  }, [worktreeId, executionHostId, chat.sessionId, chat.agent])
  return { opening, open }
}

/** A chat with no tab: closed, or moved to Done. */
export const ClosedChatRow = React.memo(function ClosedChatRow({
  worktreeId,
  executionHostId,
  chat,
  detailed,
  onSetDone
}: ClosedChatRowProps) {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { name, forkSourceId } = useStructuredChatNaming(executionHostId, chat.sessionId)
  const title = name ?? (chat.prompt.split('\n', 1)[0].trim() || formatAgentTypeLabel(chat.agent))
  const forked = forkSourceId !== null && name !== null
  const spokenTitle = forked ? forkMarkedNameText(t, title) : title
  const done = chat.doneAt !== undefined
  const time = useNowSnapshot(30_000, (now) =>
    movedTimeLabel(chat.doneAt ?? chat.closedAt, now, locale, detailed, t)
  )
  const { opening, open } = useReopenClosedChat(worktreeId, executionHostId, chat)
  const remove = useCallback(() => {
    void removeClosedStructuredAgentSession(executionHostId, chat.sessionId).catch(() => {
      toast.error(
        t('components.sidebar.closedChats.removeFailed', "Couldn't remove the chat from the list")
      )
    })
  }, [executionHostId, chat.sessionId, t])
  const removeLabel = t('components.sidebar.closedChats.remove', 'Remove from list')
  const doneLabel = done
    ? t('components.sidebar.closedChats.moveOutOfDone', 'Move out of Done')
    : t('threads.moveToDone', 'Move to Done')
  const toggleDone = onSetDone && (() => onSetDone(chat.sessionId, !done))
  const spoken = { title: spokenTitle, agent: formatAgentTypeLabel(chat.agent), time }
  const StateIcon = done ? CircleCheck : CircleSlash

  return (
    <ClosedChatMenu
      executionHostId={executionHostId}
      sessionId={chat.sessionId}
      done={done}
      doneLabel={doneLabel}
      onToggleDone={toggleDone}
      onOpen={open}
      onRemove={remove}
    >
      <div
        role="treeitem"
        aria-level={1}
        tabIndex={0}
        draggable={false}
        aria-busy={opening || undefined}
        aria-label={
          done
            ? t(
                'components.sidebar.closedChats.doneRowLabel',
                'Done chat: {{title}}, {{agent}}, {{time}}',
                spoken
              )
            : t(
                'components.sidebar.closedChats.rowLabel',
                'Closed chat: {{title}}, {{agent}}, {{time}}',
                spoken
              )
        }
        // Its own menu scope, so the workspace card's menu stays shut.
        data-worktree-context-menu-scope="closed-chat"
        data-closed-chat-row=""
        className={cn(
          'agent-disclosure-row group/closed-chat-row group/done-row worktree-agent-row-hover flex min-w-0 cursor-pointer items-center rounded-sm text-2xs text-muted-foreground',
          detailed ? '-ml-2 gap-1.5 px-2 py-1 leading-snug' : 'h-6 gap-1 px-1 leading-none',
          opening && 'cursor-progress opacity-75'
        )}
        onClick={open}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            (event.key === 'Enter' || event.key === ' ')
          ) {
            event.preventDefault()
            open()
          }
        }}
        onMouseDown={stop}
        onPointerDown={stop}
        onDragStart={stop}
      >
        <span className="inline-flex size-2.5 shrink-0 items-center justify-center">
          <StateIcon className="size-2.5" aria-hidden />
        </span>
        <span className="inline-flex shrink-0 opacity-60" title={formatAgentTypeLabel(chat.agent)}>
          <AgentTypeIcon agentType={chat.agent} size={detailed ? 14 : 13} />
        </span>
        <span className="min-w-0 flex-1 truncate" title={spokenTitle}>
          {forked ? <ForkMarkedName name={title} /> : title}
        </span>
        {done ? null : (
          <span
            className={cn(
              'shrink-0 text-3xs',
              // Makes room for the Done button beside Remove.
              toggleDone &&
                'group-focus-within/closed-chat-row:hidden group-hover/closed-chat-row:hidden'
            )}
          >
            {t('components.sidebar.closedChats.closed', 'Closed')}
          </span>
        )}
        {toggleDone ? <ChatDoneButton done={done} label={doneLabel} onClick={toggleDone} /> : null}
        {/* Time and Remove share a slot, as time and dismiss do on finished rows. */}
        <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
          <span
            className={cn(
              'pointer-events-none min-w-6 text-right tabular-nums transition-opacity duration-150 [grid-area:1/1] group-focus-within/closed-chat-row:opacity-0 group-hover/closed-chat-row:opacity-0 [@media(hover:none)]:opacity-0',
              detailed ? 'text-3xs leading-none text-muted-foreground/60' : 'text-3xs'
            )}
            aria-hidden
          >
            {time}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center justify-center rounded-sm text-muted-foreground transition-opacity duration-150 [grid-area:1/1] can-hover:opacity-0 group-focus-within/closed-chat-row:opacity-100 group-hover/closed-chat-row:opacity-100 hover:text-foreground focus-visible:opacity-100"
                aria-label={removeLabel}
                onClick={(event) => {
                  event.stopPropagation()
                  remove()
                }}
                onMouseDown={stop}
                onKeyDown={stop}
              >
                <X className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {removeLabel}
            </TooltipContent>
          </Tooltip>
        </span>
      </div>
    </ClosedChatMenu>
  )
})
