import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { SkillSharedLinkRow } from './SkillSharedLinkRow'
import type { OwnedSkillShares } from './use-owned-skill-shares'

function matchesQuery(name: string, query: string): boolean {
  return !query || name.toLocaleLowerCase('en-US').includes(query.toLocaleLowerCase('en-US').trim())
}

export function SkillSharedLinksView({
  query,
  shares: { shares, loading, error, busyShareIds, revoke, refresh }
}: {
  query: string
  shares: OwnedSkillShares
}): React.JSX.Element {
  const t = useTranslate()
  const visible = useMemo(
    () => shares.filter((share) => matchesQuery(share.name, query)),
    [query, shares]
  )

  if (error) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
        <p className="min-w-0 flex-1 text-xs text-destructive" role="alert">
          {error}
        </p>
        <Button type="button" variant="outline" size="xs" disabled={loading} onClick={refresh}>
          {t('auto.components.skills.SkillsPage.retry', 'Retry')}
        </Button>
      </div>
    )
  }

  if (loading && shares.length === 0) {
    return (
      <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
        {t('auto.components.skills.SkillSharedLinksView.loading', 'Loading shared links…')}
      </p>
    )
  }

  if (shares.length === 0) {
    return (
      <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
        {t(
          'auto.components.settings.shareSkills.noActiveLinks',
          'No active links. Publish a skill bundle from Skills to create one.'
        )}
      </p>
    )
  }

  if (visible.length === 0) {
    return (
      <p className="rounded-md border border-border p-3 text-xs text-muted-foreground">
        {t('auto.components.skills.SkillSharedLinksView.noMatches', 'No links match this search.')}
      </p>
    )
  }

  return (
    <>
      <p className="pb-2 text-xs text-muted-foreground">
        {t(
          'auto.components.settings.shareSkills.activeLinksDescription',
          'Only people with a link can open it. Unshare a link to block future inspection and installs.'
        )}
      </p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {visible.map((share) => (
          <SkillSharedLinkRow
            key={share.id}
            share={share}
            busy={busyShareIds.has(share.id)}
            onRevoke={() => void revoke(share)}
            onDeleted={refresh}
          />
        ))}
      </ul>
    </>
  )
}
