import { Search } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** The agent picker's frame while its agents or models load: the final size, with no stand-in content. */
export function AgentPickerLoadingFrame({
  height,
  hidden
}: {
  height: number
  hidden: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="flex min-h-0 flex-col"
      style={{ height }}
      data-agent-launch-picker="true"
      data-picker-pending={hidden || undefined}
      data-picker-loading=""
      aria-busy
    >
      <div className="flex h-[38px] shrink-0 items-center gap-2 border-b border-border px-[11px]">
        <Search className="size-3.5 shrink-0 opacity-50" />
        <span className="truncate text-[13px] leading-[18.57px] text-muted-foreground">
          {t('agentPicker.searchAllModelsAndAgents', 'Search all models and agents')}…
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-10 shrink-0" />
        <div className="min-w-0 flex-1 border-l border-border">
          <div role="status" className="flex h-9 items-center px-2.5 text-xs text-muted-foreground">
            {t('agentPicker.catalogLoading', 'Loading models…')}
          </div>
        </div>
      </div>
    </div>
  )
}
