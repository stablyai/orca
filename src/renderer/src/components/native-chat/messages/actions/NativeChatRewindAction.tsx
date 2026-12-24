import { useNativeChatRewindConfirm } from '../../slack-mirror/native-chat-slack-mirror'
import { History } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatRewindSurface } from './use-native-chat-rewind-host'

export function NativeChatRewindAction({
  itemId,
  rewind,
  beforeCompaction
}: {
  itemId: string
  rewind: NativeChatRewindSurface
  /** `itemId` is a compaction's command message: the action undoes that compaction. */
  beforeCompaction?: boolean
}) {
  const t = useTranslate()
  const confirm = useNativeChatRewindConfirm()
  const label = beforeCompaction
    ? t('components.native-chat.rewind.compaction.action', 'Rewind to before compaction')
    : t('components.native-chat.rewind.action', 'Rewind to here')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-50"
          aria-label={label}
          aria-description={rewind.disabledReason ?? undefined}
          aria-disabled={Boolean(rewind.disabledReason)}
          onClick={() => {
            if (!rewind.disabledReason) {
              void rewind.request(itemId, confirm, beforeCompaction)
            }
          }}
        >
          <History className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {rewind.disabledReason ?? label}
      </TooltipContent>
    </Tooltip>
  )
}
