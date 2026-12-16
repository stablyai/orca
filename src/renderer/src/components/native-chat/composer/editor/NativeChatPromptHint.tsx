import { cn } from '@/lib/class-names'

/** Reserve the compact hint's space while typing. The editor keeps its full accessible name. */
export function NativeChatPromptHint({
  compact,
  room,
  children
}: {
  compact: string | null
  room: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'group/suggestion relative',
        compact &&
          '@container/composer-hint grid grid-cols-1 text-sm [&>*]:col-start-1 [&>*]:row-start-1'
      )}
    >
      {children}
      {compact ? (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none invisible px-2 py-1 text-balance wrap-anywhere select-none group-has-[p.is-editor-empty:only-child]/suggestion:visible @max-[12em]/composer-hint:text-xs @[21em]/composer-hint:hidden',
            room ? 'text-chat-hint' : 'text-chat-foreground-faint'
          )}
        >
          {compact}
        </span>
      ) : null}
    </div>
  )
}
