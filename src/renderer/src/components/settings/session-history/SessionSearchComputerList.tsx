import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type SessionSearchServerRowEntry = { id: string; render: (collapsed: boolean) => React.ReactNode }

export function SessionSearchComputerList({
  local,
  servers,
  shownCount,
  hiddenCount,
  expanded,
  onToggleExpanded,
  hiddenFailure
}: {
  local: React.ReactNode
  servers: readonly SessionSearchServerRowEntry[]
  shownCount: number
  hiddenCount: number
  expanded: boolean
  onToggleExpanded: () => void
  /** Names servers behind "Show more" that could not be changed; they have no row to say so. */
  hiddenFailure: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div>
      {local}
      {servers.map((server, index) => (
        <div key={server.id}>{server.render(index >= shownCount)}</div>
      ))}
      {hiddenCount > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mb-2 w-full"
          onClick={onToggleExpanded}
        >
          {expanded ? (
            <>
              {t('sessionHistory.settings.showFewer', 'Show fewer')}
              <ChevronUp />
            </>
          ) : (
            <>
              {t('sessionHistory.settings.showMore', 'Show {{count}} more', {
                count: hiddenCount
              })}
              <ChevronDown />
            </>
          )}
        </Button>
      ) : null}
      {hiddenFailure ? (
        <p role="status" className="pb-3 text-center text-xs text-muted-foreground">
          {hiddenFailure}
        </p>
      ) : null}
    </div>
  )
}
