import { Mail } from 'lucide-react'
import type { SharedBotRequestView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import {
  selectRailPageHidesWorkspaceList,
  showsWorkspaceSidebarForView
} from '@/components/app-rail/app-rail-layout'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { botsFolded } from '../sidebar/reveal-bot-sidebar-row'
import { isBotsInviteBlocked } from './HiddenBotsInviteNoticeGate'

export function revealWorkspaceSidebar(): void {
  const state = useAppStore.getState()
  if (!showsWorkspaceSidebarForView(state.activeView) || selectRailPageHidesWorkspaceList(state)) {
    state.setActiveView('terminal')
  }
  if (!state.sidebarOpen) {
    state.setSidebarOpen(true)
  }
  if (state.sidebarBody === 'agents') {
    state.setSidebarBody('workspaces')
  }
}

export function enableAndRevealBots(): void {
  const state = useAppStore.getState()
  if (isBotsInviteBlocked(state.orcaProfileAuthStatus)) {
    return
  }
  const updates: Partial<GlobalSettings> = {
    ...(state.settings?.botsEnabled === false ? { botsEnabled: true } : {}),
    ...(state.settings?.showBotsSection === false ? { showBotsSection: true } : {})
  }
  if (Object.keys(updates).length > 0) {
    void state.updateSettings(updates)
  }
  revealWorkspaceSidebar()
  if (botsFolded(state)) {
    state.toggleCollapsedGroup(BOTS_GROUP_KEY)
  }
}

export function HiddenBotsInvitePill({
  requests
}: {
  requests: readonly SharedBotRequestView[]
}): React.JSX.Element {
  const t = useTranslate()
  const [first] = requests
  const label =
    requests.length === 1 && first
      ? t('bots.share.invite.invitedYou', '{{owner}} invited you', { owner: first.ownerName })
      : t('bots.share.invite.hiddenCount', '{{count}} bot invites', { count: requests.length })

  return (
    <div
      data-hidden-bots-invite-pill=""
      className="mx-2 mb-1.5 flex min-h-8 items-center gap-1.5 rounded-lg bg-worktree-sidebar-accent/70 px-2 py-1 text-xs text-worktree-sidebar-foreground transition-colors hover:bg-worktree-sidebar-accent"
    >
      <Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span title={label} className="min-w-0 flex-1 truncate font-medium">
        {label}
      </span>
      <Button type="button" size="xs" variant="outline" onClick={enableAndRevealBots}>
        {t('bots.share.invite.view', 'View invite')}
      </Button>
    </div>
  )
}
