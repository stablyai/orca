import { useMemo } from 'react'
import { BellMinus, BellOff, BellRing } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { toNotificationProjectKey } from '../../../../../../shared/notifications/notification-settings-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { GroupHeaderRow } from '../../../../../../shared/sidebar-list/row-types'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

let pendingProjectMuteWrite: Promise<void> = Promise.resolve()

function useProjectMuteState(repo: Repo, hostRepos?: ReadonlyMap<string, Repo>) {
  const keys = useMemo(
    () => [
      ...new Set((hostRepos ? [...hostRepos.values()] : [repo]).map(toNotificationProjectKey))
    ],
    [repo, hostRepos]
  )
  const muted = useAppStoreKey('settings', (s) => {
    const list = s?.notifications?.mutedNotificationProjectKeys
    return Boolean(list?.length && keys.every((k) => list.includes(k)))
  })
  return { keys, muted }
}

export function ProjectNotificationMuteMenuItem({
  repo,
  hostRepos
}: {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
}): React.JSX.Element {
  const t = useTranslate()
  const { keys, muted } = useProjectMuteState(repo, hostRepos)
  const ready = useAppStoreKey('settings', (s) => s !== null)

  const handleToggle = (): void => {
    const nextMuted = !muted
    const keySet = new Set(keys)
    // Serialize rapid toggles so each write reads the acknowledged muted list.
    pendingProjectMuteWrite = pendingProjectMuteWrite
      .catch(() => {})
      .then(async () => {
        const notifications = useAppStore.getState().settings?.notifications
        if (!notifications) {
          return
        }
        const mutedNotificationProjectKeys = nextMuted
          ? [...new Set([...notifications.mutedNotificationProjectKeys, ...keys])]
          : notifications.mutedNotificationProjectKeys.filter((k) => !keySet.has(k))
        await appStoreActions.updateSettings({
          notifications: { ...notifications, mutedNotificationProjectKeys }
        })
      })
  }

  return (
    <DropdownMenuItem onSelect={handleToggle} disabled={!ready}>
      {muted ? <BellRing className="size-3.5" /> : <BellMinus className="size-3.5" />}
      {muted
        ? t(
            'auto.components.sidebar.WorktreeContextMenu.unmuteNotifications',
            'Unmute Notifications'
          )
        : t('auto.components.sidebar.WorktreeContextMenu.muteNotifications', 'Mute Notifications')}
    </DropdownMenuItem>
  )
}

function RepoHeaderMutedBadge({
  repo,
  hostRepos
}: {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!useProjectMuteState(repo, hostRepos).muted) {
    return null
  }
  const label = t('auto.components.sidebar.WorktreeCard.notificationsMuted', 'Notifications muted')
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-repo-header-muted-indicator=""
      className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground/70"
    >
      <BellOff className="size-3" aria-hidden="true" />
    </span>
  )
}

export function RepoHeaderIndicators({ row }: { row: GroupHeaderRow }): React.JSX.Element | null {
  return row.repo ? (
    <>
      <RepoHeaderMutedBadge repo={row.repo} hostRepos={row.hostRepos} />
      <RepoScanUnavailableIndicator repo={row.repo} headerHostId={row.hostId} />
    </>
  ) : null
}
