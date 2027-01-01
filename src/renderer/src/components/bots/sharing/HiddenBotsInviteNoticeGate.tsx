import React, { Suspense } from 'react'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from '#shared/orca-profiles/orca-cloud-team-policy'
import { isManagedAuthBlocked } from '#shared/orca-profiles/orca-managed-auth-gate'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { sidebarSectionVisibility } from '@/lib/sidebar-section-visibility'
import { useSharedBotRequests } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'

const HiddenBotsInvitePill = lazy(() =>
  import('./HiddenBotsInvitePill').then((m) => ({ default: m.HiddenBotsInvitePill }))
)

const ELIGIBLE_FIELDS = ['settings', 'orcaProfileAuthStatus'] as const

const renderNoFallback = (): null => null

export function isBotsInviteBlocked(auth: OrcaProfileAuthStatus | null): boolean {
  return (
    isManagedAuthBlocked(auth) ||
    isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.bots)
  )
}

function selectHiddenBotsInviteEligible(
  state: Pick<AppState, (typeof ELIGIBLE_FIELDS)[number]>
): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  const auth = state.orcaProfileAuthStatus
  if (auth?.state !== 'connected' || isBotsInviteBlocked(auth)) {
    return false
  }
  return !sidebarSectionVisibility(state.settings, selectBotsEnabled(state)).bots
}

export const HiddenBotsInviteNoticeGate = React.memo(function HiddenBotsInviteNoticeGate() {
  const eligible = useAppStoreFields(ELIGIBLE_FIELDS, selectHiddenBotsInviteEligible)
  const requests = useSharedBotRequests(eligible)
  if (!eligible || requests.length === 0) {
    return null
  }
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.hidden-bots-invite"
      surface="sidebar"
      fallback={renderNoFallback}
    >
      <Suspense fallback={null}>
        <HiddenBotsInvitePill requests={requests} />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  )
})
