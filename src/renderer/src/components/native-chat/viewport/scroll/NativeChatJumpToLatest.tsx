// Keep mounted for fading; hidden state is inert and excluded from assistive technology.
// Icon-only glass circle: a translucent blurred panel fill and the composer's hairline keep it light over busy text.
// Over a worker pill or its open card it rides 8px above them (--native-chat-worker-jump-lift);
// in a pane too short for both it steps aside while the card is open.

import { ArrowDown, ArrowUp } from 'lucide-react'
import { formatKeybinding } from '#shared/keybindings/formatting'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  keepFocusOnPress,
  NATIVE_CHAT_FLOATING_BUTTON_CLASS,
  NATIVE_CHAT_JUMP_BACK_SHORTCUT
} from './native-chat-floating-button'

function JumpButton({
  visible,
  name,
  onJump,
  shortcut,
  children
}: {
  visible: boolean
  name: string
  onJump: () => void
  shortcut?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={name}
          aria-keyshortcuts={shortcut}
          data-shown={visible}
          inert={!visible}
          aria-hidden={!visible || undefined}
          onMouseDown={keepFocusOnPress}
          onClick={onJump}
          className={cn(NATIVE_CHAT_FLOATING_BUTTON_CLASS, 'w-8 shrink-0')}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <span className="flex items-center gap-2">
          {name}
          {shortcut && (
            <ShortcutKeyCombo
              size="compact"
              keys={formatKeybinding(shortcut, getShortcutPlatform())}
            />
          )}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

export function NativeChatJumpToLatest({
  visible,
  onJump,
  onJumpBack,
  label,
  beside
}: {
  visible: boolean
  onJump: () => void
  onJumpBack?: () => void
  /** Jump to latest by default; names the button and its tooltip. */
  label?: string
  /** Another floating button sharing its row, before it. */
  beside?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const name = label ?? t('components.native-chat.jumpToLatest', 'Jump to latest')
  return (
    <div
      data-native-chat-jump-latest=""
      className="pointer-events-none absolute inset-x-0 bottom-[max(calc(var(--spacing)*3),var(--native-chat-worker-jump-lift,0px))] flex items-end justify-center gap-2 px-12 @max-lg:px-3"
    >
      {beside}
      {onJumpBack && (
        <JumpButton
          visible
          name={t('components.native-chat.jumpBack', 'Jump back')}
          onJump={onJumpBack}
          shortcut={NATIVE_CHAT_JUMP_BACK_SHORTCUT}
        >
          <ArrowUp className="size-4" />
        </JumpButton>
      )}
      <JumpButton visible={visible} name={name} onJump={onJump}>
        <ArrowDown className="size-4" />
      </JumpButton>
    </div>
  )
}
