import EmojiPicker, { EmojiStyle, Theme } from 'emoji-picker-react'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useTranslate } from '@/i18n/use-translate'

/** Searchable emoji grid with categories and recent picks. Loaded on demand: the chunk is large. */
export function NativeChatMarkdownEmojiPanel({
  onPick
}: {
  onPick: (emoji: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Theme.AUTO follows the OS setting, which can disagree with Orca's painted theme.
  const isDarkTheme = useDocumentDarkTheme()
  return (
    // The class carries the app's colors for this library; compact is its in-popover layout.
    <div className="repo-icon-emoji-picker w-72" data-compact>
      <EmojiPicker
        emojiStyle={EmojiStyle.NATIVE}
        height={320}
        width="100%"
        lazyLoadEmojis
        onEmojiClick={(data) => onPick(data.emoji)}
        previewConfig={{ showPreview: false }}
        searchPlaceholder={t(
          'auto.components.settings.RepositoryIconPicker.searchEmojiPlaceholder',
          'Search emoji'
        )}
        theme={isDarkTheme ? Theme.DARK : Theme.LIGHT}
      />
    </div>
  )
}
