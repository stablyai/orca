import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function ArtifactLinkLookupStatus({
  checking,
  onRetry
}: {
  checking: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return checking ? (
    <div className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground transition-opacity delay-200 duration-0 starting:opacity-0">
      <Loader2 className="size-3.5 animate-spin" />
      {t(
        'auto.components.artifacts.ArtifactPublishButton.checkingLink',
        'Checking for an existing link…'
      )}
    </div>
  ) : (
    <div className="space-y-3 p-4">
      <p className="text-xs leading-5 text-muted-foreground">
        {t(
          'auto.components.artifacts.ArtifactPublishButton.checkFailed',
          'Could not check for an existing link.'
        )}
      </p>
      <Button type="button" variant="outline" size="sm" className="w-full" onClick={onRetry}>
        {t('auto.components.artifacts.ArtifactPublishButton.tryAgain', 'Try again')}
      </Button>
    </div>
  )
}
