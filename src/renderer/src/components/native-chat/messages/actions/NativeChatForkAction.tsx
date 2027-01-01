import { GitFork, Loader2 } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatForkRowAction } from './use-native-chat-fork'

export function NativeChatForkAction({
  itemId,
  fork
}: {
  itemId: string
  fork: NativeChatForkRowAction
}) {
  const t = useTranslate()
  const isPendingThisRow = fork.pendingItemId === itemId
  const label = isPendingThisRow
    ? t('components.native-chat.fork.cancelAction', 'Cancel forking this chat')
    : t('components.native-chat.fork.action', 'Fork from this response')
  // Disabled while support is still being learned or another response is forking.
  const disabledReason =
    fork.pendingItemId !== null && !isPendingThisRow
      ? t('components.native-chat.fork.pending', 'Forking this chat…')
      : fork.support.kind === 'unknown'
        ? t('components.native-chat.fork.checking', 'Checking whether this chat can fork…')
        : null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-chat-hint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-50"
          aria-label={label}
          aria-description={disabledReason ?? undefined}
          aria-disabled={disabledReason !== null}
          onClick={() => {
            if (isPendingThisRow) {
              fork.cancel?.()
            } else if (disabledReason === null) {
              void fork.request(itemId)
            }
          }}
        >
          {isPendingThisRow ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <GitFork className="size-3.5" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {isPendingThisRow
          ? t(
              'components.native-chat.fork.pendingCancelTooltip',
              'Forking this chat… Click to cancel'
            )
          : (disabledReason ??
            t(
              'components.native-chat.fork.tooltip',
              'Fork from this response. The new chat includes this whole response, up to the end of its turn.'
            ))}
      </TooltipContent>
    </Tooltip>
  )
}
