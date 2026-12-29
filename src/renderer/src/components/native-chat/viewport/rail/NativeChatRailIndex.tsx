import { List } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** The rail as a counter of your messages. Resting on it opens the whole list, a click also takes the
 *  keyboard to the list's filter. It never moves or changes under the pointer. */
export function NativeChatRailIndex({
  position,
  total,
  listId,
  onHover,
  onOpen
}: {
  position: number
  total: number
  /** Null while the list is closed. */
  listId: string | null
  onHover: (pressed: boolean) => void
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.railLabel', 'Your messages')
  const count = t('components.native-chat.railMatchCount', '{{count}} of {{total}}', {
    count: position,
    total
  })
  return (
    <button
      type="button"
      data-native-chat-rail-index
      tabIndex={0}
      aria-label={`${label}, ${count}`}
      aria-expanded={listId !== null}
      aria-controls={listId ?? undefined}
      aria-keyshortcuts="Alt+ArrowDown"
      onPointerMove={(event) => {
        if (event.pointerType !== 'touch' && listId === null) {
          onHover(event.buttons !== 0)
        }
      }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onOpen}
      className="flex w-full cursor-pointer flex-col items-center gap-1 rounded-md py-1.5 text-2xs leading-none text-muted-foreground/70 tabular-nums hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-foreground"
    >
      <List aria-hidden className="size-3.5" />
      <span aria-hidden>{position}</span>
      <span aria-hidden className="h-px w-3 bg-current opacity-40" />
      <span aria-hidden>{total}</span>
    </button>
  )
}
