import type { ComponentProps } from 'react'
import { Button } from '@/components/ui/button'

// Disabled reads as grey, not faded --primary: half-opacity accent looks live on coloured themes.
export const DISABLED_CLASSES =
  'disabled:bg-foreground/12 disabled:text-muted-foreground disabled:opacity-100'

/** The composer's round primary action (Send, Stop, Steer). `compact` fits a one-line box, beside its + button. */
export function NativeChatComposerPrimaryButton({
  variant = 'default',
  size = 'default',
  focusComposer,
  ...props
}: Omit<ComponentProps<typeof Button>, 'size' | 'className' | 'onMouseDown'> & {
  size?: 'default' | 'compact'
  focusComposer?: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant={variant}
      size={size === 'compact' ? 'icon-round-compact' : 'icon-round'}
      className={DISABLED_CLASSES}
      {...props}
      onMouseDown={(event) => {
        // A press keeps focus where it was; a focused button drops it to <body> when it disables.
        event.preventDefault()
        // Except in another split's chat editor, where Cmd/Ctrl+Enter would still send that chat's draft.
        const button = event.currentTarget
        const focusedChat = button.ownerDocument.activeElement
          ?.closest('[data-native-chat-prompt-editor]')
          ?.closest('[data-native-chat-root]')
        if (event.button === 0 && focusedChat && !focusedChat.contains(button)) {
          focusComposer?.()
        }
      }}
    />
  )
}
