import { useState } from 'react'
import { FileDiff } from 'lucide-react'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getRuntimeGitCommitCompare } from '@/runtime/source-control/git/runtime-git-diff-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { appStoreActions } from '@/store/actions'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { sayNativeChatRewindCheckpointUnavailable } from './native-chat-rewind-copy'
import type { NativeChatRewindSurface } from './use-native-chat-rewind-host'

/** Opens every change made to the files since this message, as a commit. */
export function NativeChatChangesSinceAction({
  itemId,
  markdown,
  workspace,
  changesSince
}: {
  itemId: string
  markdown: string
  workspace: RuntimeFileOperationArgs & { worktreeId: string; worktreePath: string }
  changesSince: NonNullable<NativeChatRewindSurface['changesSince']>
}): React.JSX.Element {
  const t = useTranslate()
  const [opening, setOpening] = useState(false)
  const label = t('components.native-chat.changesSince.action', 'Changes since this message')
  const open = async (): Promise<void> => {
    const since = await changesSince(itemId)
    if ('reason' in since) {
      toast.message(sayNativeChatRewindCheckpointUnavailable(since.reason))
      return
    }
    const { summary, entries } = await getRuntimeGitCommitCompare(workspace, since.commitOid)
    if (summary.status !== 'ready') {
      throw new Error(summary.errorMessage)
    }
    if (entries.length === 0) {
      toast.message(
        t('components.native-chat.changesSince.none', 'No files changed since this message.')
      )
      return
    }
    const { target, worktreeId, worktreePath } = workspace
    const title = `${label}: ${ellipsizeCodeUnits(markdown.trim().split('\n', 1)[0], 80)}`
    appStoreActions.openCommitAllDiffs(
      worktreeId,
      worktreePath,
      summary,
      entries,
      markdown ? title : label,
      undefined,
      { runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null }
    )
  }
  const failed = t(
    'components.native-chat.changesSince.failed',
    "Couldn't show the changes since this message. Try again."
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-50"
          aria-label={label}
          aria-disabled={opening}
          onClick={() => {
            if (!opening) {
              setOpening(true)
              void open()
                .catch(() => toast.error(failed))
                .finally(() => setOpening(false))
            }
          }}
        >
          <FileDiff className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
