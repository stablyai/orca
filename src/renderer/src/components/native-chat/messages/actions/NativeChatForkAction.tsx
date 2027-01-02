import { GitFork, Loader2, PanelRightOpen } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatForkRowAction } from './use-native-chat-fork'

type ForkActionProps = {
  itemId: string
  fork: NativeChatForkRowAction
}

export function NativeChatForkAction(props: ForkActionProps) {
  return (
    <>
      <ForkButton {...props} />
      <ForkButton {...props} side />
    </>
  )
}

function ForkButton({ itemId, fork, side = false }: ForkActionProps & { side?: boolean }) {
  const t = useTranslate()
  const label = side
    ? t('components.native-chat.sideChat.fromResponse', 'Open a side chat from this response')
    : t('components.native-chat.fork.action', 'Fork from this response')
  const Icon = side ? PanelRightOpen : GitFork
  const pending = fork.pendingItemId === itemId && Boolean(fork.pendingSideChat) === side
  const disabledReason =
    fork.pendingItemId !== null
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
            if (disabledReason === null) {
              void fork.request(itemId, side ? {} : undefined)
            }
          }}
        >
          {pending ? (
            <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <Icon className="size-3.5" />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {disabledReason ??
          (side
            ? label
            : t(
                'components.native-chat.fork.tooltip',
                'Fork from this response. The new chat includes this whole response, up to the end of its turn.'
              ))}
      </TooltipContent>
    </Tooltip>
  )
}
