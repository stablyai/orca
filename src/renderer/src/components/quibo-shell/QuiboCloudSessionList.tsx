import type React from 'react'
import { useState } from 'react'
import { Cloud, ExternalLink, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboCloudSession,
  QuiboCloudSessionStatus
} from '../../../../shared/quibo/cloud-session'
import { QuiboAgentPlaceBadge } from './QuiboAgentPlaceBadge'

const PREVIEW_COUNT = 5

type QuiboCloudSessionListProps = {
  sessions: readonly QuiboCloudSession[]
  onOpen: (session: QuiboCloudSession) => void
  onTeleport: (session: QuiboCloudSession) => void
}

function statusLabel(status: QuiboCloudSessionStatus, t: Translate): string {
  switch (status) {
    case 'branch':
      return t('quibo.shell.cloud.statusBranch', 'Branch pushed')
    case 'draft':
      return t('quibo.shell.cloud.statusDraft', 'Draft PR')
    case 'open':
      return t('quibo.shell.cloud.statusOpen', 'PR open')
    case 'merged':
      return t('quibo.shell.cloud.statusMerged', 'PR merged')
    case 'closed':
      return t('quibo.shell.cloud.statusClosed', 'PR closed')
    case 'unknown':
      return t('quibo.shell.cloud.statusUnknown', 'Unknown')
  }
}

export function QuiboCloudSessionList({
  sessions,
  onOpen,
  onTeleport
}: QuiboCloudSessionListProps): React.JSX.Element {
  const t = useTranslate()
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? sessions : sessions.slice(0, PREVIEW_COUNT)
  const hiddenCount = sessions.length - shown.length

  return (
    <div data-testid="quibo-cloud-sessions" className="mb-1">
      {shown.map((session) => (
        <div key={session.id} className="rounded px-1.5 py-1">
          <div className="flex items-center gap-1.5 text-foreground">
            <Cloud className="size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={session.id}>
              {session.ticket ?? session.id}
            </span>
            <QuiboAgentPlaceBadge place="cloud" />
          </div>
          <div className="mt-0.5 pl-[18px] text-2xs text-muted-foreground">
            <div>
              {statusLabel(session.status, t)}
              {session.prNumber === null ? null : ` · #${session.prNumber}`}
            </div>
            <div className="truncate" title={session.branch ?? undefined}>
              {session.branch ?? t('quibo.shell.cloud.noBranch', 'No branch found')}
            </div>
          </div>
          <div className="mt-0.5 flex items-center gap-1 pl-3">
            <Button variant="ghost-inset" size="xs-compact" onClick={() => onOpen(session)}>
              <ExternalLink />
              {t('quibo.shell.cloud.open', 'Open')}
            </Button>
            <Button variant="ghost-inset" size="xs-compact" onClick={() => onTeleport(session)}>
              <SquareTerminal />
              {t('quibo.shell.cloud.teleport', 'Teleport')}
            </Button>
          </div>
        </div>
      ))}
      {hiddenCount > 0 ? (
        <Button variant="ghost-inset" size="xs-compact" onClick={() => setShowAll(true)}>
          {t('quibo.shell.cloud.showMore', 'Show {{count}} more', { count: hiddenCount })}
        </Button>
      ) : null}
    </div>
  )
}
