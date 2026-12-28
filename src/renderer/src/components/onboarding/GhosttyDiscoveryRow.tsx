import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { TerminalConfigImportPreview } from '../../../../shared/terminal/appearance/terminal-config-import-preview'
import ghosttyIcon from '../../../../../resources/ghostty.svg'
import { useTranslate } from '@/i18n/use-translate'
import type { DiscoveryState } from './ThemeStep'

export function GhosttyDiscoveryRow({
  discovery,
  importing,
  disabled,
  onImport
}: {
  discovery: DiscoveryState
  importing: boolean
  disabled: boolean
  onImport: (preview: TerminalConfigImportPreview) => void
}) {
  const t = useTranslate()
  // Non-Mac discovery remains idle; hide it instead of leaving a permanent looking placeholder.
  if (discovery.status === 'absent' || discovery.status === 'idle') {
    return null
  }

  if (discovery.status === 'detecting') {
    return (
      <div className="flex min-h-[46px] items-center gap-2.5 rounded-lg border border-dashed border-border/80 bg-transparent px-3.5 py-2 text-xs text-muted-foreground">
        <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 motion-reduce:animate-none" />
        {t('auto.components.onboarding.ThemeStep.2c3aa538f8', 'Looking for a Ghostty config…')}
      </div>
    )
  }

  if (discovery.status === 'imported') {
    return (
      <div className="flex min-h-[46px] items-center gap-2.5 rounded-lg border border-border/80 bg-muted/20 px-3.5 py-2 text-xs text-foreground">
        <Check className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 leading-relaxed">
          <span className="font-medium">
            {t('auto.components.onboarding.ThemeStep.78b6386140', 'Imported from Ghostty.')}
          </span>
          {discovery.fields.length > 0 && (
            <span className="text-muted-foreground"> {discovery.fields.join(' · ')}</span>
          )}
        </span>
      </div>
    )
  }

  const { preview, fields } = discovery
  return (
    <div
      className="flex min-h-[46px] items-center gap-3 rounded-lg border border-border/80 bg-muted/20 px-3.5 py-2"
      title={preview.configPath ?? undefined}
    >
      <img src={ghosttyIcon} alt="" className="size-4 shrink-0" />
      <div className="min-w-0 flex-1 text-xs leading-relaxed text-foreground">
        <span className="font-medium">
          {t('auto.components.onboarding.ThemeStep.7ee9234e54', 'Ghostty config detected.')}
        </span>{' '}
        <span className="text-muted-foreground">
          {t('auto.components.onboarding.ThemeStep.248c812283', 'Import')}{' '}
          {fields.length > 0
            ? fields.map((f) => f.toLowerCase()).join(', ')
            : t('auto.components.onboarding.ThemeStep.906c4373fe', 'settings')}
          ?
        </span>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={importing || disabled}
        onClick={() => onImport(preview)}
      >
        {importing
          ? t('auto.components.onboarding.ThemeStep.ad19e5c916', 'Importing…')
          : t('auto.components.onboarding.ThemeStep.248c812283', 'Import')}
      </Button>
    </div>
  )
}
