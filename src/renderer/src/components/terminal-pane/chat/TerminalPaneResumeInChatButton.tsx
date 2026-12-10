import { shallow } from 'zustand/shallow'
import { MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { resolveCliChatResumeSource } from '../../tab-bar/session-actions/cli-chat-resume-source'
import {
  runCliChatResume,
  useCliChatResumePending
} from '../../tab-bar/session-actions/cli-chat-resume-run'

export function TerminalPaneResumeInChatButton({
  tabId,
  worktreeId,
  paneKey
}: {
  tabId: string
  worktreeId: string
  paneKey: string
}): React.JSX.Element {
  const t = useTranslate()
  const source = useAppStoreWithHostStatuses(
    (state, statuses) =>
      resolveCliChatResumeSource(state, statuses, {
        tab: { id: tabId, worktreeId },
        paneKey
      }),
    shallow
  )
  const pending = useCliChatResumePending(source)
  const updateRequired = source?.hostUpdateRequired === true
  const busy = source?.busy === true
  const label = t('components.tab.bar.SortableTabContextMenu.switchToChatView', 'Continue in chat')
  const tooltip = busy
    ? t(
        'components.native-chat.resumeInNewChat.agentBusy',
        'Wait for the current turn to finish, then switch surfaces.'
      )
    : updateRequired
      ? t(
          'components.native-chat.resumeInNewChat.hostUpdateRequired',
          'Update Orca on this host to continue in Chat UI.'
        )
      : label

  return (
    <Tooltip>
      {/* A disabled button gets no pointer events, so the span carries the update tooltip. */}
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={updateRequired || busy ? 0 : undefined}>
          <Button
            type="button"
            variant="pane-title"
            size="icon-xs"
            // A disabled button's tooltip is unreachable by screen readers, so the label carries the reason.
            aria-label={updateRequired || busy ? `${label}. ${tooltip}` : label}
            disabled={!source || pending || updateRequired || busy}
            aria-busy={pending || busy || undefined}
            onClick={(event) => {
              event.stopPropagation()
              if (source) {
                void runCliChatResume(source, true)
              }
            }}
          >
            <MessagesSquare className="size-3" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
