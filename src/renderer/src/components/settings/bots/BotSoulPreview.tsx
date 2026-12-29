import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { useTranslate } from '@/i18n/use-translate'

/** A bot's SOUL.md as its owner reads it in Settings, with quiet section headings. */
export function BotSoulPreview({ content }: { content: string }): React.JSX.Element {
  const t = useTranslate()
  if (!content.trim()) {
    return (
      <p className="text-xs text-muted-foreground">
        {t('settings.bots.soulEmpty', 'No instructions yet. Double-click or select Edit to write.')}
      </p>
    )
  }
  return (
    <CommentMarkdown
      content={content}
      variant="document"
      // As in chat: a tag such as `<rules>` and a path such as `src/__tests__/` are shown as written.
      htmlAsText="unpaired"
      singleTildeStrikethrough={false}
      className="text-[13px] leading-[20px] text-foreground/90 [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:text-2xs [&_h2]:font-semibold [&_h2]:tracking-wider [&_h2]:text-muted-foreground [&_h2]:uppercase [&_h3]:text-[13px] [&_h3]:font-semibold"
    />
  )
}
