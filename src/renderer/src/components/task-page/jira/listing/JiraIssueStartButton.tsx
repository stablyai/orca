import { ArrowRight, MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { startTaskInChat, useCanStartTaskChat } from '@/lib/work-items/start-task-chat'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import type { JiraStartMode } from './jira-start-mode-storage'

/** The icon start button on a Jira card; the Jira view's start mode decides whether it opens the workspace dialog or a chat. */
export function JiraIssueStartButton({
  issue,
  startMode,
  onStartWorkspace
}: {
  issue: JiraIssue
  startMode: JiraStartMode
  onStartWorkspace: (issue: JiraIssue) => void
}): React.JSX.Element {
  const t = useTranslate()
  const canStartChat = useCanStartTaskChat()
  const startsChat = startMode === 'chat'
  const blocked = startsChat && !canStartChat
  const label = startsChat
    ? t('auto.components.TaskPage.startInChat', 'Start in chat')
    : t('auto.components.TaskPage.9497f2787c', 'Start workspace')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button gets no pointer events, so the span carries the tooltip and keeps the click off the card. */}
        <span className="inline-flex" onClick={(event) => event.stopPropagation()}>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={blocked}
            onClick={(event) => {
              event.stopPropagation()
              if (startsChat) {
                startTaskInChat({ provider: 'jira', ...issue })
              } else {
                onStartWorkspace(issue)
              }
            }}
            aria-label={
              startsChat
                ? t('jira.board.startChatFrom', 'Start chat from {{key}}', { key: issue.key })
                : t('auto.components.TaskPage.ff90d0abc7', 'Start workspace from {{value0}}', {
                    value0: issue.key
                  })
            }
          >
            {startsChat ? (
              <MessageSquare className="size-3.5" />
            ) : (
              <ArrowRight className="size-3.5" />
            )}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {blocked
          ? t('auto.components.TaskPage.startInChatNeedsWorkspace', 'Select a workspace first')
          : label}
      </TooltipContent>
    </Tooltip>
  )
}
