import { Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatRewindSurface } from './use-native-chat-rewind-host'

export function NativeChatStoppedTurnRevert({
  itemId,
  rewind
}: {
  itemId: string
  rewind: NativeChatRewindSurface
}): React.JSX.Element {
  const t = useTranslate()
  const explanation =
    rewind.disabledReason ??
    t(
      'components.native-chat.rewind.revertStoppedExplanation',
      'Remove this prompt and its reply, and put the prompt back in the input. File changes are kept.'
    )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-tool"
          size="xs"
          aria-description={explanation}
          aria-disabled={Boolean(rewind.disabledReason)}
          onClick={() => {
            if (!rewind.disabledReason) {
              void rewind.revert(itemId)
            }
          }}
        >
          <Undo2 />
          {t('components.native-chat.rewind.revertStopped', 'Revert')}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {explanation}
      </TooltipContent>
    </Tooltip>
  )
}
