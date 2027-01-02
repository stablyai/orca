import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { visibleWithOverflow } from '#shared/list-overflow'

const VISIBLE_COMPUTER_LIMIT = 6

type SessionSearchServerRowEntry = { id: string; render: (collapsed: boolean) => React.ReactNode }

export function SessionSearchComputerList({
  local,
  servers
}: {
  local: React.ReactNode
  servers: readonly SessionSearchServerRowEntry[]
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const { visible, hiddenCount } = visibleWithOverflow(servers, VISIBLE_COMPUTER_LIMIT - 1)
  const shownCount = expanded ? servers.length : visible.length
  // Show paired subheads only when servers exist; one local row needs no heading.
  const showSubheads = servers.length > 0
  return (
    <div>
      {showSubheads ? (
        <p className="pt-4 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {t('sessionHistory.settings.thisComputer', 'This computer')}
        </p>
      ) : null}
      {local}
      {showSubheads ? (
        <p className="pt-4 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {t('sessionHistory.settings.remoteServers', 'Orca remote servers')}
        </p>
      ) : null}
      {servers.map((server, index) => (
        <div key={server.id}>{server.render(index >= shownCount)}</div>
      ))}
      {hiddenCount > 0 ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full"
          onClick={() => setExpanded((value) => !value)}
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
