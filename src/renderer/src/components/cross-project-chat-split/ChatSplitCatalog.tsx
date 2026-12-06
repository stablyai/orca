import { useMemo, useState } from 'react'
import { useDraggable } from '@dnd-kit/core'
import { GripVertical, MessageSquare, SquareTerminal } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { createChatSplitCatalogSelector, type ChatSplitChoice } from './chat-split-catalog'
import { useChatSplitStore } from './chat-split-state'
import { placeChatInWorkbench } from './chat-split-placement'
import { sameChatSplitReference } from './chat-split-reference'

function CatalogChat({ choice }: { choice: ChatSplitChoice }): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const selected = split.panes.find((pane) =>
    sameChatSplitReference(pane.reference, choice.reference)
  )
  const shown = selected?.reference?.tabId === choice.reference.tabId
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: choice.key,
    data: { reference: choice.reference }
  })
  return (
    <Button
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      type="button"
      variant={shown ? 'secondary' : 'ghost-inset'}
      size="menu"
      className="h-auto w-full justify-start text-left touch-none"
      style={{ opacity: isDragging ? 0.5 : undefined }}
      aria-label={`${t('chatSplit.useChat', 'Show chat')}: ${choice.project} · ${choice.title}`}
      data-chat-split-source={choice.key}
      data-current={shown || undefined}
      onClick={() => {
        placeChatInWorkbench(choice.reference)
      }}
    >
      <GripVertical className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-xs font-medium">{choice.project}</span>
        <span className="truncate text-xs text-muted-foreground">{choice.title}</span>
        <span className="truncate text-2xs font-mono text-muted-foreground">{choice.path}</span>
      </span>
      {choice.contentType === 'terminal' ? (
        <SquareTerminal className="size-3.5 shrink-0" aria-hidden="true" />
      ) : shown ? (
        <MessageSquare className="size-3.5 shrink-0" />
      ) : null}
    </Button>
  )
}

export function ChatSplitCatalog(): React.JSX.Element {
  const t = useTranslate()
  const selectChoices = useMemo(() => createChatSplitCatalogSelector(), [])
  const choices = useAppStore(selectChoices)
  const [query, setQuery] = useState('')
  const filtered = choices.filter((choice) =>
    `${choice.project} ${choice.title} ${choice.path}`
      .toLocaleLowerCase()
      .includes(query.toLocaleLowerCase())
  )
  return (
    <aside
      className="flex w-56 max-w-[35%] shrink-0 flex-col border-r bg-background text-foreground"
      aria-label={t('chatSplit.catalog', 'Project chats')}
      data-chat-split-catalog=""
    >
      <div className="flex flex-col gap-2 p-3">
        <span className="text-xs font-medium">{t('chatSplit.catalog', 'Project chats')}</span>
        <Input
          density="compact"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t('chatSplit.search', 'Search chats')}
          placeholder={t('chatSplit.search', 'Search chats')}
        />
        <p className="text-2xs text-muted-foreground">
          {t(
            'chatSplit.dragHint',
            'Click to add. Drag to an edge to split, or to the center to replace.'
          )}
        </p>
      </div>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {filtered.map((choice) => (
          <CatalogChat key={choice.key} choice={choice} />
        ))}
        {filtered.length === 0 ? (
          <p className="p-3 text-xs text-muted-foreground">
            {choices.length === 0
              ? t(
                  'chatSplit.noChats',
                  'Open a native chat or CLI terminal in a project to add it here.'
                )
              : t('chatSplit.noMatches', 'No matching chats.')}
          </p>
        ) : null}
      </div>
    </aside>
  )
}
