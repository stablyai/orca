import { ContextMenuContent } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'

type TabContextMenuContentProps = Pick<
  React.ComponentProps<typeof ContextMenuContent>,
  'children' | 'onCloseAutoFocus'
> & { wide?: boolean }

export function TabContextMenuContent({
  wide,
  children,
  onCloseAutoFocus
}: TabContextMenuContentProps): React.JSX.Element {
  // Radix flips the menu, but neither side of the click may fit.
  return (
    <ContextMenuContent
      animation="none"
      onCloseAutoFocus={onCloseAutoFocus}
      className={cn(
        'max-w-[calc(100vw-1rem)] whitespace-nowrap',
        '[--menu-shift:max(0px,100%_-_var(--radix-context-menu-content-available-width)_+_4px)]',
        'data-[side=left]:translate-x-(--menu-shift) data-[side=right]:-translate-x-(--menu-shift)',
        wide && 'min-w-[13rem]'
      )}
    >
      {children}
    </ContextMenuContent>
  )
}
