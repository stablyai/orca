import { useMemo } from 'react'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '@/components/settings/section-layout/SettingsGroup'
import { SkillSharedLinkRow } from './SkillSharedLinkRow'
import type { OwnedSkillShares } from './use-owned-skill-shares'

export function SkillSharedLinksView({
  query,
  shares: {
    shares,
    loading,
    error,
    busyShareIds,
    pendingPackageDeletes,
    revoke,
    refresh,
    packageDeleted
  },
  bounded = false
}: {
  query: string
  shares: OwnedSkillShares
  /** Scrolls past five links instead of growing, for a list that sits inside a longer page. */
  bounded?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const visible = useMemo(() => {
    const searchQuery = toComposedSearchQuery(foldSearchText(query.trim()))
    if (searchQuery.lower.length === 0) {
      return shares
    }
    return shares.filter((share) =>
      includesComposedSearchText(foldSearchText(share.name), searchQuery)
    )
  }, [query, shares])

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
      <ul
        className={cn(
          'divide-y divide-border rounded-md border border-border',
          // Collapsed rows are ~53px; the cap shows five and half the sixth.
          bounded &&
            visible.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
            'scrollbar-sleek scrollbar-sleek-persistent max-h-74 overflow-y-auto overscroll-contain'
        )}
      >
        {visible.map((share) => (
          <SkillSharedLinkRow
            key={share.id}
            share={share}
            busy={busyShareIds.has(share.id)}
            pendingPackageDeletes={pendingPackageDeletes}
            onRevoke={() => void revoke(share)}
            onDeleted={() => packageDeleted(share.packageId)}
          />
        ))}
      </ul>
    </>
  )
}
