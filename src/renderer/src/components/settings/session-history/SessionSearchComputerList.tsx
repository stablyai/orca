import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function SessionSearchComputerList({
  local,
  children,
  hiddenCount,
  expanded,
  onToggleExpanded
}: {
  local: React.ReactNode
  children: React.ReactNode
  hiddenCount: number
  expanded: boolean
  onToggleExpanded: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div>
      {local}
      {children}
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
    </div>
  )
}
