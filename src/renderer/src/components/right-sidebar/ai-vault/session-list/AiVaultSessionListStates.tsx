import { ArchiveRestore, LoaderCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

export function SessionLoadingState({
  showLabel = true
}: {
  showLabel?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-2 py-2" aria-busy="true">
      {showLabel ? (
        <div className="mb-2 flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
          <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
          <span>
            {t(
              'auto.components.right.sidebar.AiVaultPanelControls.scanningSessions',
              'Scanning sessions'
            )}
          </span>
        </div>
      ) : null}
      <div className="space-y-1.5">
        {Array.from({ length: 6 }, (_, index) => (
          <div
            key={index}
            className="flex items-start gap-2 rounded-lg bg-foreground/5 px-2.5 py-2.5"
          >
            <div className="mt-1 size-4 rounded-full bg-foreground/10" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="h-3 w-4/5 rounded-sm bg-foreground/10" />
              <div className="h-2.5 w-3/5 rounded-sm bg-foreground/8" />
              <div className="h-2.5 w-2/5 rounded-sm bg-foreground/6" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function EmptyState({ title }: { title: string }): React.JSX.Element {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4 text-center text-muted-foreground">
      <ArchiveRestore className="mb-3 size-7 opacity-50" />
      <p className="text-sm font-medium wrap-anywhere">{title}</p>
    </div>
  )
}
