import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  effectiveAgentCliUpdateMode,
  agentCliPolicy
} from '../../../../shared/updater/agent-cli-update-mode'
import type { AppState } from '@/store/types'
import { Suspense, useCallback, useEffect, useState, type JSX } from 'react'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { CodexSharedSettingsNoticeCard } from '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard'
import { AppRailIntroHost } from '../../components/app-rail/intro/AppRailIntroHost'
import { useMediaQuery } from '@/hooks/use-media-query'
import { NotificationCardStack } from '../../components/notifications/NotificationCardStack'
import { StarNagCard } from '../../components/star-nag/StarNagCard'
import { WorkspaceCleanupRunCard } from '../../components/workspace-cleanup/removal/run/WorkspaceCleanupRunCard'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { OverlayBoundary } from './app-root-surface-boundaries'
import { useAppStore } from '../../store/index'
import {
  subscribeAppStoreKeys,
  useAppStoreFields,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import { selectOnboardingSettled } from '@/store/onboarding/onboarding-settled-gate'

const AgentCliUpdateCard = lazy(() =>
  import('../../components/agent-cli-update/AgentCliUpdateCard').then((module) => ({
    default: module.AgentCliUpdateCard
  }))
)

const ChatUiHereCornerCard = lazy(() =>
  import('../../components/feature-tips/ChatUiHereCornerCard').then((module) => ({
    default: module.ChatUiHereCornerCard
  }))
)
const UpdateCard = lazy(() =>
  import('../../components/maintenance/update-card/UpdateCard').then((module) => ({
    default: module.UpdateCard
  }))
)
const UnexpectedSignoutCard = lazy(() =>
  import('../../components/unexpected-signout/UnexpectedSignoutCard').then((module) => ({
    default: module.UnexpectedSignoutCard
  }))
)

// Why the build define: an off build must emit no consent chunk at all.
const AgentHookConsentHost =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside electron-vite builds; a bare read throws.
  typeof ORCA_AGENT_HOOK_CONSENT_ACTIVE !== 'undefined' && ORCA_AGENT_HOOK_CONSENT_ACTIVE
    ? lazy(() =>
        import('../../components/agent-hook-consent/AgentHookConsentHost').then((module) => ({
          default: module.AgentHookConsentHost
        }))
      )
    : null

type AgentHookConsentRouteState = Pick<AppState, 'settings'>

// Why inline fields: importing the consent helpers would move their chunk into everyone's boot graph.
// The birth record and the whole-computer answer never revert, so a settled "no" holds all session.
function readAgentHookConsentCandidate(s: AgentHookConsentRouteState): boolean | null {
  if (!s.settings) {
    return null
  }
  const admission = s.settings.agentHookAdmission
  return admission?.version === 2 && admission.state === 'new' && !s.settings.agentHookPrompt
}

function isAgentHookConsentDue(
  s: Pick<AppState, 'settings' | 'persistedUIReady' | 'onboardingSettled'>
): boolean {
  return (
    selectOnboardingSettled(s) &&
    readAgentHookConsentCandidate(s) === true &&
    s.settings?.agentStatusHooksEnabled !== false
  )
}

/** Mounts the hooks question only for an undecided new profile, so other users load nothing. */
function AgentHookConsentSlot(): JSX.Element | null {
  if (!window.api?.agentHookConsent || !isMainWindow() || isPairedWebClientWindow()) {
    return null
  }
  return <AgentHookConsentCandidateGate />
}

// Why not a keyed hook: existing profiles must hold no subscription once settings load.
function AgentHookConsentCandidateGate(): JSX.Element | null {
  const [candidate, setCandidate] = useState(() =>
    readAgentHookConsentCandidate(useAppStore.getState())
  )
  useEffect(() => {
    if (candidate !== null) {
      return
    }
    const check = (): void => setCandidate(readAgentHookConsentCandidate(useAppStore.getState()))
    const unsubscribe = subscribeAppStoreKeys(['settings'], check)
    check()
    return unsubscribe
  }, [candidate])
  const finish = useCallback(() => setCandidate(false), [])
  return candidate ? <AgentHookConsentMount onDone={finish} /> : null
}

function AgentHookConsentMount({ onDone }: { onDone: () => void }): JSX.Element | null {
  const activeView = useAppStoreKey('activeView')
  const due = useAppStoreFields(
    ['settings', 'persistedUIReady', 'onboardingSettled'],
    isAgentHookConsentDue
  )
  // Why latch: answering sets the prompt, and the card must stay to show the result.
  const [mounted, setMounted] = useState(false)
  if (due && !mounted) {
    setMounted(true)
  }
  if (!mounted || !AgentHookConsentHost) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <OverlayBoundary boundaryId="overlay.agent-hook-consent" resetKey={activeView}>
        <AgentHookConsentHost onDone={onDone} />
      </OverlayBoundary>
    </Suspense>
  )
}

// Why module level: a dead branch inside the compiled component would still keep a memo slot.
const agentHookConsentSlot = AgentHookConsentHost ? <AgentHookConsentSlot /> : null

export const AGENT_CLI_INVITE_AFTER_ONBOARDING_MS = 48 * 60 * 60 * 1000

/** New users get the auto-update ask once they've lived with Orca for two days. */
export function isAgentCliInviteAllowed(onboardingClosedAt: number | null, now: number): boolean {
  return (
    onboardingClosedAt !== null && now - onboardingClosedAt >= AGENT_CLI_INVITE_AFTER_ONBOARDING_MS
  )
}

// The CLI invitation is independent of the app updater's sidebar pill.
function agentCliCardGate(
  { agentCliUpdates, settings, orcaProfileAuthStatus }: AppState,
  inviteAllowed: boolean | null
) {
  if (!agentCliUpdates.size) {
    return null
  }
  const policy = agentCliPolicy(orcaProfileAuthStatus)
  const mode = effectiveAgentCliUpdateMode(settings, policy)
  if (mode === 'off' && agentCliUpdates.size === 1 && agentCliUpdates.has('')) {
    return null
  }
  const local = agentCliUpdates.get('')
  if (
    local &&
    settings &&
    settings.agentCliUpdateMode === undefined &&
    policy === 'member' &&
    mode === 'remind' &&
    !local.runs.claude &&
    !isPairedWebClientWindow() &&
    window.api?.agentCliAutoUpdate
  ) {
    // Unknown onboarding state: mount nothing rather than flash the standard card before the invite.
    if (inviteAllowed === null) {
      return null
    }
    if (!inviteAllowed) {
      return 'standard'
    }
    return settings.agentCliAutoUpdatePromptSeen ? 'seen' : 'invite'
  }
  return 'standard'
}

/** The bottom-right notification stack and every card that shares it. */
export function AppNotificationCards({
  activeView,
  shouldMountUpdateCard,
  chatUiHereCornerCardOpen,
  onChatUiHereCornerCardClose,
  onboardingClosedAt
}: {
  activeView: TopLevelView
  shouldMountUpdateCard: boolean
  chatUiHereCornerCardOpen: boolean
  onChatUiHereCornerCardClose: () => void
  /** Undefined until onboarding state loads; null while onboarding is still open. */
  onboardingClosedAt: number | null | undefined
}): JSX.Element {
  const mainWindow = isMainWindow()
  // Why mount time: the window is judged per launch, so crossing 48h mid-session waits for the next one.
  const [mountedAt] = useState(() => Date.now())
  const inviteAllowed =
    onboardingClosedAt === undefined ? null : isAgentCliInviteAllowed(onboardingClosedAt, mountedAt)
  // Keep the lazy card chunk unloaded until the main window has CLI update state.
  const cliCard = useAppStore((s) => (mainWindow ? agentCliCardGate(s, inviteAllowed) : null))
  const suppressStandardCliToast = useAppStoreKey('statusBarVisible')
  const mountCliCard = cliCard !== null && (!suppressStandardCliToast || cliCard !== 'standard')

  const compact = useMediaQuery('(max-width: 48rem), (max-height: 30rem)')
  const stackIntro = useAppStoreKey('appRailIntroStage', (stage) => compact && stage === 'intro')
  const intro = mainWindow ? (
    <OverlayBoundary boundaryId="overlay.app-rail-intro" resetKey={activeView}>
      <AppRailIntroHost stacked={stackIntro} />
    </OverlayBoundary>
  ) : null

  return (
    <>
      {!stackIntro ? intro : null}
      <NotificationCardStack>
        {stackIntro ? intro : null}
        {mainWindow && chatUiHereCornerCardOpen ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.chat-ui-here-corner-card" resetKey={activeView}>
              <ChatUiHereCornerCard onClose={onChatUiHereCornerCardClose} />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mountCliCard && cliCard ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.agent-cli-update-card" resetKey={activeView}>
              <AgentCliUpdateCard gate={cliCard} inviteOnly={suppressStandardCliToast} />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mainWindow && shouldMountUpdateCard ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.update-card" resetKey={activeView}>
              <UpdateCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        {mainWindow ? (
          <Suspense fallback={null}>
            <OverlayBoundary boundaryId="overlay.unexpected-signout" resetKey={activeView}>
              <UnexpectedSignoutCard />
            </OverlayBoundary>
          </Suspense>
        ) : null}
        <OverlayBoundary boundaryId="overlay.workspace-cleanup-run" resetKey={activeView}>
          <WorkspaceCleanupRunCard />
        </OverlayBoundary>
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.star-nag" resetKey={activeView}>
            <StarNagCard />
          </OverlayBoundary>
        ) : null}
        {mainWindow ? (
          <OverlayBoundary boundaryId="overlay.codex-shared-settings-notice" resetKey={activeView}>
            <CodexSharedSettingsNoticeCard />
          </OverlayBoundary>
        ) : null}
        {agentHookConsentSlot}
      </NotificationCardStack>
    </>
  )
}
