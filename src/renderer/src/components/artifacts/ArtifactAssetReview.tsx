import { useState } from 'react'
import { Share2 } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { publicAssetBase } from './artifact-public-base'
import type { PreparedArtifactRequest } from './artifact-publish-flow'

export function ArtifactAssetReview({
  held,
  disabled,
  onConfirm
}: {
  held: PreparedArtifactRequest
  disabled: boolean
  onConfirm: (url: string, choice?: 'recover' | 'discard') => void
}): React.JSX.Element {
  const t = useTranslate()
  const [site, setSite] = useState('')
  const base = publicAssetBase(site)
  if (held.recoveryConfirmation) {
    return (
      <div className="space-y-2">
        <p className="text-xs leading-5 text-muted-foreground">{held.notice}</p>
        <Button
          type="button"
          className="w-full"
          size="sm"
          disabled={disabled}
          onClick={() => onConfirm('', 'recover')}
        >
          {t(
            'auto.components.artifacts.ArtifactPublishButton.recoverSaved',
            'Resend saved version and recover link'
          )}
        </Button>
        <Button
          type="button"
          className="w-full"
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => onConfirm('', 'discard')}
        >
          {t(
            'auto.components.artifacts.ArtifactPublishButton.discardAndShare',
            'Discard recovery and share'
          )}
        </Button>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {held.assetReview?.applyBase && (
        <label className="block space-y-1 text-xs text-muted-foreground">
          <span>
            {t(
              'auto.components.artifacts.ArtifactPublishButton.publicBase',
              'Optional HTTPS folder for missing media, dynamic assets and links'
            )}
          </span>
          <Input
            density="compact"
            value={site}
            onChange={(event) => setSite(event.target.value)}
            aria-invalid={base === null}
          />
          {base === null && (
            <span>
              {t(
                'auto.components.artifacts.ArtifactPublishButton.invalidBase',
                'Use an HTTPS URL without credentials, query or fragment.'
              )}
            </span>
          )}
        </label>
      )}
      <p className="scrollbar-sleek max-h-48 overflow-y-auto text-xs leading-5 break-all whitespace-pre-line text-muted-foreground">
        {held.notice}
      </p>
      <Button
        type="button"
        size="sm"
        className="w-full"
        disabled={disabled || base === null}
        onClick={() => {
          if (base !== null) {
            onConfirm(base)
          }
        }}
      >
        <Share2 />
        {held.assetReview?.originalOnly
          ? t(
              'auto.components.artifacts.ArtifactPublishButton.shareOriginal',
              'Share original HTML only'
            )
          : held.assetReview
            ? t(
                'auto.components.artifacts.ArtifactPublishButton.confirmAssets',
                'Confirm public share'
              )
            : t('auto.components.artifacts.ArtifactPublishButton.shareAnyway', 'Share anyway')}
      </Button>
    </div>
  )
}
