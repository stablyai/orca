import { EmojiPicker } from '@/components/ui/emoji-picker'
import { useTranslate } from '@/i18n/use-translate'

/** Searchable emoji grid. Loaded on demand with the composer's emoji button. */
export function NativeChatMarkdownEmojiPanel({
  onPick
}: {
  onPick: (emoji: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="w-72">
      <EmojiPicker
        // Opened from a button, so typing should search right away, also after the lazy load.
        autoFocusSearch
        compact
        height={320}
        onSelect={onPick}
        searchPlaceholder={t(
          'auto.components.settings.RepositoryIconPicker.searchEmojiPlaceholder',
          'Search emoji'
        )}
        showPreview={false}
        surface="popover"
        width="100%"
      />
    </div>
  )
}
