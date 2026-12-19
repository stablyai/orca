import { useEffect } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import {
  openFixCommit,
  useAgentStatus,
  type AgentStatusTarget
} from './diff-comment-agent-status-store'

type Props = AgentStatusTarget & { onContentResize: () => void }

export function DiffCommentAgentStatus({
  onContentResize,
  ...target
}: Props): React.JSX.Element | null {
  const { reply, fix } = useAgentStatus(target)

  useEffect(() => {
    onContentResize()
    // Resize only when the content changes; the callback is recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reply?.text, fix?.commitId])

  if (!reply && !fix) {
    return null
  }

  const openFix = async (): Promise<void> => {
    if (!fix) {
      return
    }
    const failure = await openFixCommit(target.worktreeId, fix)
    if (failure !== null) {
      toast.error(
        failure ||
          translate(
            'auto.components.diff.comments.DiffCommentAgentStatus.openFailed',
            'Could not open the commit'
          )
      )
    }
  }

  return (
    <div className="mt-2 border-t border-border pt-2 text-xs">
      <div className="flex items-center gap-2">
        <span className="font-medium">
          {fix
            ? translate('auto.components.diff.comments.DiffCommentAgentStatus.resolved', 'Resolved')
            : translate('auto.components.diff.comments.DiffCommentAgentStatus.replied', 'Replied')}
        </span>
        {reply && <span className="text-muted-foreground">{reply.sender}</span>}
        {fix && (
          <Button
            type="button"
            variant="link"
            size="xs"
            title={fix.subject}
            onClick={() => void openFix()}
          >
            {fix.shortId}
          </Button>
        )}
      </div>
      {reply && <div className="mt-1 whitespace-pre-wrap break-words">{reply.text}</div>}
    </div>
  )
}
