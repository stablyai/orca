import { Link2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function WorktreeSharedPathList({
  paths,
  saving,
  onRemove
}: {
  paths: readonly string[]
  saving: boolean
  onRemove: (path: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="py-4">
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/30">
          <Link2 className="size-4 text-muted-foreground" />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-sm font-medium">
              {t('auto.components.settings.WorktreeSymlinksSection.b814c618e2', 'Linked paths')}
            </h4>
            <span className="text-[11px] text-muted-foreground">
              {paths.length === 1
                ? t('auto.components.settings.WorktreeSymlinksSection.9ea912d811', '1 path')
                : t(
                    'auto.components.settings.WorktreeSymlinksSection.d72ba8dc68',
                    '{{value0}} paths',
                    { value0: paths.length }
                  )}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {paths.map((path) => (
              <span
                key={path}
                title={path}
                className="inline-flex min-w-0 max-w-full items-center gap-1 truncate rounded-md border border-border/50 bg-muted/35 py-1 pl-2 pr-1 font-mono text-[11px] text-foreground/80"
              >
                <span className="truncate">{path}</span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={saving}
                  onClick={() => onRemove(path)}
                  aria-label={t(
                    'auto.components.settings.WorktreeSymlinksSection.1c1e35b219',
                    'Remove {{value0}}',
                    { value0: path }
                  )}
                  className="size-4 shrink-0 rounded-sm"
                >
                  <X className="size-3" />
                </Button>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
