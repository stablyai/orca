import { AtSign, Slash } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatPickerTrigger } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'

/** Opens the `/` command menu or the `@` mention list, as typing its trigger at the caret does. */
export function NativeChatPickerTriggerButton({
  trigger,
  disabled,
  labeled = false,
  onOpen
}: {
  trigger: NativeChatPickerTrigger
  disabled?: boolean
  /** In the overflow menu, the button names itself beside its icon. */
  labeled?: boolean
  onOpen: (trigger: NativeChatPickerTrigger) => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = trigger === '/' ? Slash : AtSign
  const label =
    trigger === '/'
      ? t('components.native-chat.composer.commandMenu', 'Commands and skills')
      : t('components.native-chat.composer.mentionMenu', 'Mention')
  const button = (
    <Button
      type="button"
      variant="ghost"
      size={labeled ? 'sm' : 'icon-sm'}
      aria-label={labeled ? undefined : label}
      disabled={disabled}
      // A press keeps the caret in the message box, where the trigger goes.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onOpen(trigger)}
      className={labeled ? undefined : 'pointer-coarse:size-11'}
    >
      <Icon className="size-4" />
      {labeled ? label : null}
    </Button>
  )
  if (labeled) {
    return button
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
