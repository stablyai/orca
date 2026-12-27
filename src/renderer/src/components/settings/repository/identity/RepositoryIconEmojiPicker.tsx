import { toast } from 'sonner'
import type { RepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import { sanitizeRepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import { EmojiPicker } from '@/components/ui/emoji-picker'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type RepositoryIconEmojiPickerProps = {
  selectedEmoji: string
  onSetIcon: (repoIcon: RepoIcon | null) => void
  /** Hover-card layout: shorter, no preview strip or "Current" line. */
  compact?: boolean
  /** Dialog layout: nine square cells per row, filling this height. */
  roomyHeight?: number
}

export function RepositoryIconEmojiPicker({
  selectedEmoji,
  onSetIcon,
  compact = false,
  roomyHeight
}: RepositoryIconEmojiPickerProps): React.JSX.Element {
  const t = useTranslate()

  const handleEmojiSelect = (emoji: string): void => {
    // ZWJ/skin-tone sequences can exceed sanitizeRepoIcon’s UTF-16 cap.
    const repoIcon = sanitizeRepoIcon({ type: 'emoji', emoji })
    if (!repoIcon) {
      toast.error(
        t(
          'auto.components.settings.RepositoryIconPicker.emojiTooLongForRepoIcon',
          "This emoji can't be used as a repo icon."
        )
      )
      return
    }
    onSetIcon(repoIcon)
  }

  return (
    <>
      <div
        className={cn('overflow-hidden rounded-md', !compact && 'border border-border')}
        data-compact={compact || undefined}
      >
        <EmojiPicker
          // Inline emoji tabs can mount with Settings; autofocus would steal the search field.
          autoFocusSearch={false}
          compact={compact}
          roomy={roomyHeight !== undefined}
          height={roomyHeight ?? (compact ? 220 : 340)}
          onSelect={handleEmojiSelect}
          searchPlaceholder={t(
            'auto.components.settings.RepositoryIconPicker.searchEmojiPlaceholder',
            'Search emoji'
          )}
          selectedEmoji={selectedEmoji}
          showPreview={!compact}
        />
      </div>
      {selectedEmoji && !compact ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {t(
            'auto.components.settings.RepositoryIconPicker.currentEmojiSelection',
            'Current: {{value0}}',
            { value0: selectedEmoji }
          )}
        </p>
      ) : null}
    </>
  )
}
