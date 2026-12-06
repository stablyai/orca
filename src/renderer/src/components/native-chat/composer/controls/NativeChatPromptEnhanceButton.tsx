import { Loader2, Sparkles, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export type NativeChatPromptEnhanceControl = {
  mode: 'enhance' | 'loading' | 'undo'
  disabled: boolean
  reason?: string
  activate: () => void
}

export function NativeChatPromptEnhanceButton({
  control
}: {
  control: NativeChatPromptEnhanceControl
}): React.JSX.Element {
  const translate = useTranslate()
  const label =
    control.mode === 'undo'
      ? translate('components.native-chat.composer.promptEnhance.undo', 'Undo prompt enhancement')
      : control.mode === 'loading'
        ? translate(
            'components.native-chat.composer.promptEnhance.cancel',
            'Cancel prompt enhancement'
          )
        : translate('components.native-chat.composer.promptEnhance.title', 'Enhance prompt')
  const hint =
    control.reason ??
    (control.mode === 'enhance'
      ? translate(
          'components.native-chat.composer.promptEnhance.disclosure',
          'Send this draft to the configured model for rewriting.'
        )
      : label)
  const Icon = control.mode === 'loading' ? Loader2 : control.mode === 'undo' ? Undo2 : Sparkles
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="pointer-coarse:size-10 aria-disabled:cursor-default"
          aria-label={label}
          aria-disabled={control.disabled || undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!control.disabled) {
              control.activate()
            }
          }}
        >
          <Icon
            className={control.mode === 'loading' ? 'size-4 motion-safe:animate-spin' : 'size-4'}
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
