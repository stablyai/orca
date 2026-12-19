import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  joinLinkIsActive,
  joinLinkStateLabel,
  joinLinkUsesLabel
} from '../../../../../shared/orchestration/fleet-dashboard/worker-join-display'
import type { WorkerJoin } from './use-worker-join'

/** Every link minted here: kind, uses, expiry; Revoke stops new joins and keeps the members. */
export function WorkerJoinLinksList({
  join,
  nowMs
}: {
  join: WorkerJoin
  nowMs: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const links = join.links.items ?? []
  const active = links.filter((link) => joinLinkIsActive(link, nowMs))
  if (links.length === 0 && !join.links.error) {
    return null
  }
  return (
    <div className="mt-3 border-t border-border pt-2" data-fleet-join-links>
      <button
        type="button"
        className="flex w-full items-center gap-1 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        {t('fleet.join.links.title', 'Join links ({{active}} active of {{n}})', {
          active: active.length,
          n: links.length
        })}
      </button>
      {open ? (
        join.links.error ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {t('fleet.page.sectionError', 'Not available: {{reason}}', {
              reason: join.links.error
            })}
          </p>
        ) : (
          <ul className="mt-1 space-y-1">
            {links.map((link) => (
              <li key={link.id} className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">
                    {link.label ??
                      (link.kind === 'pool'
                        ? t('fleet.join.workers.pool', 'pool {{name}}', { name: link.pool ?? '' })
                        : t('fleet.join.links.hostLink', 'machine link'))}
                  </span>
                  <span className="text-muted-foreground">
                    {' · '}
                    {joinLinkUsesLabel(t, link)}
                    {' · '}
                    {joinLinkStateLabel(t, link, nowMs)}
                  </span>
                </span>
                {link.revokedAt ? null : (
                  <Button size="xs" variant="ghost" onClick={() => void join.revokeLink(link.id)}>
                    {t('fleet.join.links.revoke', 'Revoke')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  )
}
