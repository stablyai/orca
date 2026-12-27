import { Bookmark, LoaderCircle, Pencil, Trash2 } from 'lucide-react'
import type { SparsePreset } from '../../../../../../shared/worktree/create-types'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

type SparsePresetSettingsRowProps = {
  preset: SparsePreset
  confirmingDeleteId: string | null
  deletingPresetId: string | null
  submitting: boolean
  onEdit: (preset: SparsePreset) => void
  onDelete: (preset: SparsePreset) => void
  onClearDeleteConfirm: () => void
}

export function SparsePresetSettingsRow({
  preset,
  confirmingDeleteId,
  deletingPresetId,
  submitting,
  onEdit,
  onDelete,
  onClearDeleteConfirm
}: SparsePresetSettingsRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Older or hand-edited presets may have bad timestamps; keep Settings usable.
  const updatedLabel = formatSparsePresetUpdatedAt(preset.updatedAt, intlLocale)
  const isDeleting = deletingPresetId === preset.id

  return (
    <div data-settings-row="" className="py-3">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/30">
          <Bookmark className="size-4 text-muted-foreground" />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="min-w-0 truncate text-sm font-medium">{preset.name}</h4>
            <span className="text-[11px] text-muted-foreground">
              {preset.directories.length === 1
                ? t(
                    'auto.components.settings.SparsePresetSettingsSection.9d3c087fc0',
                    '1 directory'
                  )
                : t(
                    'auto.components.settings.SparsePresetSettingsSection.d7b3f0bdc3',
                    '{{value0}} directories',
                    { value0: preset.directories.length }
                  )}
            </span>
            <span className="text-[11px] text-muted-foreground">
              {updatedLabel
                ? t(
                    'auto.components.settings.SparsePresetSettingsSection.568d7e1e49',
                    'Updated {{value0}}',
                    { value0: updatedLabel }
                  )
                : t(
                    'auto.components.settings.SparsePresetSettingsSection.ba9ad2d4cd',
                    'Updated date unknown'
                  )}
            </span>
          </div>
          <SparsePresetDirectoryPreview directories={preset.directories} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t(
              'auto.components.settings.SparsePresetSettingsSection.fe1f2c6572',
              'Edit {{value0}}',
              { value0: preset.name }
            )}
            data-edit-preset={preset.id}
            onClick={() => onEdit(preset)}
            disabled={submitting || deletingPresetId !== null}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant={confirmingDeleteId === preset.id ? 'destructive' : 'ghost'}
            size="sm"
            aria-label={t(
              'auto.components.settings.SparsePresetSettingsSection.2ef2b2674b',
              'Delete {{value0}}',
              { value0: preset.name }
            )}
            onClick={() => void onDelete(preset)}
            onBlur={onClearDeleteConfirm}
            disabled={submitting || deletingPresetId !== null}
            className={cn(
              'w-[6.5rem] px-2 text-xs',
              confirmingDeleteId !== preset.id && 'text-muted-foreground'
            )}
          >
            {isDeleting ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Trash2 className="size-3.5" />
            )}
            {isDeleting
              ? t('auto.components.settings.SparsePresetSettingsSection.a7bcf206b1', 'Deleting')
              : confirmingDeleteId === preset.id
                ? t('auto.components.settings.SparsePresetSettingsSection.755c6a1a0d', 'Confirm')
                : t('auto.components.settings.SparsePresetSettingsSection.6fa754d20f', 'Delete')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function formatSparsePresetUpdatedAt(timestamp: number, intlLocale: string): string | null {
  if (!Number.isFinite(timestamp)) {
    return null
  }

  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  return new Intl.DateTimeFormat(intlLocale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(date)
}

function SparsePresetDirectoryPreview({
  directories
}: {
  directories: string[]
}): React.JSX.Element {
  const t = useTranslate()
  const visibleDirectories = directories.slice(0, 6)
  const hiddenCount = directories.length - visibleDirectories.length

  return (
    <div className="flex flex-wrap gap-1.5">
      {visibleDirectories.map((directory) => (
        <span
          key={directory}
          className="min-w-0 max-w-full truncate rounded-md border border-border/50 bg-muted/35 px-2 py-1 font-mono text-[11px] text-foreground/80"
          title={directory}
        >
          {directory}
        </span>
      ))}
      {hiddenCount > 0 ? (
        <span className="rounded-md border border-border/50 bg-muted/35 px-2 py-1 text-[11px] text-muted-foreground">
          {t(
            'auto.components.settings.SparsePresetSettingsSection.8b64731aaf',
            '+{{value0}} more',
            { value0: hiddenCount }
          )}
        </span>
      ) : null}
    </div>
  )
}
