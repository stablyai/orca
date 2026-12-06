import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useChatSplitStore } from './chat-split-state'
import { focusChatSplitPane } from './chat-split-activation'
import { chatSplitReferenceKey, createChatSplitCatalogSelector } from './chat-split-catalog'
import { sameChatSplitReference } from './chat-split-reference'

export function ChatSplitPicker({ paneId }: { paneId: string }): React.JSX.Element {
  const t = useTranslate()
  const split = useChatSplitStore((state) => state.snapshot)
  const selectChoices = useMemo(() => createChatSplitCatalogSelector(), [])
  const choices = useAppStore(selectChoices)
  const reference = split.panes.find((pane) => pane.id === paneId)?.reference
  const value = reference ? chatSplitReferenceKey(reference) : ''
  const selected = choices.find((choice) => choice.key === value)
  return (
    <Select
      value={value}
      onValueChange={(key) => {
        const choice = choices.find((item) => item.key === key)
        if (choice) {
          useChatSplitStore.getState().setPane(paneId, choice.reference)
          if (split.enabled) {
            focusChatSplitPane(paneId)
          }
        }
      }}
    >
      <SelectTrigger
        size="xs"
        className="w-full min-w-0"
        aria-label={t('chatSplit.chooseChat', 'Choose an existing chat')}
      >
        <SelectValue placeholder={t('chatSplit.chooseChat', 'Choose an existing chat')}>
          {(selected ? `${selected.project} · ${selected.title}` : undefined) ??
            (reference ? t('chatSplit.chatUnavailable', 'Chat unavailable') : undefined)}
        </SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" className="max-w-md">
        {choices.length === 0 ? (
          <div className="p-3 text-xs text-muted-foreground">
            {t(
              'chatSplit.noChats',
              'Open a native chat or CLI terminal in a project to add it here.'
            )}
          </div>
        ) : null}
        {choices.map((choice) => (
          <SelectItem
            key={choice.key}
            value={choice.key}
            disabled={split.panes.some(
              (pane) =>
                pane.id !== paneId && sameChatSplitReference(pane.reference, choice.reference)
            )}
          >
            <span className="flex min-w-0 flex-col items-start">
              <span className="max-w-full truncate">
                {choice.project} · {choice.title}
              </span>
              <span className="max-w-full truncate text-2xs text-muted-foreground font-mono">
                {choice.path}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
