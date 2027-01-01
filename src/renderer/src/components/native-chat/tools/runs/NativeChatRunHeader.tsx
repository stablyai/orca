import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { NativeChatToolIconName } from '#shared/native-chat/tools/native-chat-tool-icon'
import { NativeChatLiveSweep } from '../../conversation/turns/NativeChatLiveClock'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'

/** The row button of a tool run or a background command: its icon, then its words and marks. */
export function NativeChatRunHeaderButton({
  iconName,
  className,
  children,
  ...button
}: Omit<React.ComponentProps<'button'>, 'type'> & {
  iconName: NativeChatToolIconName | null
}): React.JSX.Element {
  return (
    <button
      {...button}
      type="button"
      className={cn(
        'group/tool-run flex min-h-6 min-w-0 items-baseline gap-1.5 rounded-md py-0.5 text-left text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        className
      )}
    >
      {iconName ? (
        <span className="flex h-[1lh] shrink-0 items-center self-start">
          <NativeChatToolRunIcon iconName={iconName} className="text-chat-foreground-faint" />
        </span>
      ) : null}
      {children}
    </button>
  )
}

export function NativeChatRunHeaderWords({
  words,
  running,
  dir,
  className
}: {
  words: React.ComponentProps<typeof NativeChatLiveSweep>['words']
  running: boolean
  dir?: 'auto'
  className?: string
}): React.JSX.Element {
  return (
    <span
      dir={dir}
      className={cn(
        'min-w-0 text-sm leading-relaxed transition-colors',
        className,
        running
          ? 'relative text-muted-foreground'
          : 'text-chat-foreground-faint group-hover/tool-run:text-chat-foreground'
      )}
    >
      {words}
      {running ? <NativeChatLiveSweep words={words} /> : null}
    </span>
  )
}

export function NativeChatRunHeaderCheck(): React.JSX.Element {
  return (
    <span className="flex h-[1lh] shrink-0 items-center self-start">
      <Check aria-hidden className="size-3 shrink-0 text-chat-foreground-faint" />
    </span>
  )
}
