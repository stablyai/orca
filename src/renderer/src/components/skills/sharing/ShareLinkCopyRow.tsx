import { Check } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'

export function ShareLinkCopyRow({ url }: { url: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-3 rounded-md border border-border p-3">
      <div className="flex size-8 items-center justify-center rounded-full bg-secondary text-secondary-foreground">
        <Check className="size-4" />
      </div>
      <p className="min-w-0 flex-1 truncate font-mono text-xs">{url}</p>
      <CopyTextButton
        showLabel
        variant="outline"
        size="sm"
        text={url}
        writeText={copyLinkText}
        label={t('auto.components.skills.SkillShareReviewContent.6d6233a3a4', 'Copy link')}
      />
    </div>
  )
}
