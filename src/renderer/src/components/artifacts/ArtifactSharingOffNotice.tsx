import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function ArtifactSharingOffNotice({
  teamBlocked,
  onOpenSettings
}: {
  teamBlocked: boolean
  onOpenSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2">
      <div className="space-y-0.5">
        <p className="text-xs font-medium">
          {teamBlocked
            ? t('settings.artifacts.teamDisabled', 'Artifact sharing is turned off by your team.')
            : t(
                'auto.components.artifacts.ArtifactPublishButton.publishingOffTitle',
                'Artifact sharing is off'
              )}
        </p>
        {!teamBlocked && (
          <p className="text-[11px] leading-4 text-muted-foreground">
            {t(
              'auto.components.artifacts.ArtifactPublishButton.publishingOffDescription',
              'Learn about public links and enable sharing in Settings.'
            )}
          </p>
        )}
      </div>
      <Button type="button" variant="outline" size="sm" className="w-full" onClick={onOpenSettings}>
        {t(
          'auto.components.artifacts.ArtifactPublishButton.openSettings',
          'Open Artifacts settings'
        )}
        <ArrowRight />
      </Button>
    </div>
  )
}
