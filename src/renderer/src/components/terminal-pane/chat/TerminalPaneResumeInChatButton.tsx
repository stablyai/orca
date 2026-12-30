import { useContext } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { shallow } from '@/store/shallow'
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
import { CliChatResumeTooltipText } from '../../tab-bar/session-actions/cli-chat-resume-tooltip'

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
  const confirm = useContext(ConfirmationDialogContext)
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
  const label = t(
    'auto.components.right.sidebar.AiVaultSessionRow.resumeInNewNativeChat',
    'Resume in New Chat'
  )
  const updateReason = updateRequired
    ? t(
        'components.native-chat.resumeInNewChat.hostUpdateRequired',
        'Update Orca on this host to continue in Chat UI.'
      )
    : null

  return (
    <Tooltip>
      {/* A disabled button gets no pointer events, so the span carries the update tooltip. */}
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={updateRequired ? 0 : undefined}>
          <Button
            type="button"
            variant="pane-title"
            size="icon-xs"
            // A disabled button's tooltip is unreachable by screen readers, so the label carries the reason.
            aria-label={updateReason ? `${label}. ${updateReason}` : label}
            disabled={!source || pending || updateRequired}
            aria-busy={pending || undefined}
            onClick={(event) => {
              event.stopPropagation()
              if (source) {
                void runCliChatResume(source, confirm, true)
              }
            }}
          >
            <MessagesSquare className="size-3" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {updateReason ?? (
          <>
            <span className="block">{label}</span>
            <CliChatResumeTooltipText />
          </>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
