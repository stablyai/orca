import { resolvePaneTitleDecision } from '../../titles/terminal-title-evidence'
import { resolvePaneRendererPolicy } from '../../render-health/terminal-renderer-policy'
import { useAppStore } from '@/store'
import { resolveInitialTitleCacheTimerEntry } from '../../titles/cache-timer-seeding'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneAgentTurn, PaneSessionBase } from '../pane-session-field-groups'

export type PaneTitleObservation = {
  hasConsideredInitialCacheTimerSeed: boolean
  lastObservedRawTitle?: string | null
  onTitleChange: (
    title: string,
    rawTitle: string,
    meta?: { staleWorkingTitleClear?: boolean }
  ) => void
}

type PaneTitleObservationSession = PaneSessionBase &
  PaneAgentTurn &
  PaneTitleObservation &
  Pick<
    ConnectPanePtySession,
    | 'paneForegroundAgentTracker'
    | 'getPaneScopedRendererOwner'
    | 'manager'
    | 'allowInitialIdleCacheSeed'
  >

export function installPaneTitleObservation(session: PaneTitleObservationSession): void {
  session.lastObservedRawTitle = null
  session.onTitleChange = (
    title: string,
    rawTitle: string,
    meta?: { staleWorkingTitleClear?: boolean }
  ): void => {
    if (!meta?.staleWorkingTitleClear && resolveExplicitTerminalTitleAgentType(rawTitle)) {
      session.paneForegroundAgentTracker.onAgentStartupObserved()
    }
    // Share owner-aware display/title/completion/GPU decisions so raw title text cannot override stronger pane identity (#7428/#7447).
    const decision = resolvePaneTitleDecision({
      normalizedTitle: title,
      rawTitle,
      displayOwnerAgentType: session.getAuthoritativePaneAgent()
    })
    const paneTitle = decision.displayTitle
    session.lastObservedRawTitle = decision.rawTitle
    const rendererPolicy = resolvePaneRendererPolicy({
      rawTitle,
      isGeminiTerminalTitle: session.deps.isGeminiTerminalTitle,
      ownerAgentType: session.getPaneScopedRendererOwner(),
      userGpuMode: useAppStore.getState().settings?.terminalGpuAcceleration ?? 'auto'
    })
    session.manager.setPaneGpuRendering(session.pane.id, rendererPolicy.gpuEnabled)
    // Only active split titles drive the tab to avoid flicker; focus changes copy the newly active pane’s stored title.
    session.deps.setRuntimePaneTitle(session.deps.tabId, session.pane.id, paneTitle, {
      alsoTabTitle: session.manager.getActivePane()?.id === session.pane.id,
      rawTitle: decision.rawTitle
    })
    // Stale expiry updates display without feeding completion; silence mid-task is not observed idle.
    if (!meta?.staleWorkingTitleClear && session.bellCompletionArbitration.syncTrackingEnabled()) {
      const activeHookStatus = useAppStore.getState().agentStatusByPaneKey.get(session.cacheKey)
      if (!session.shouldSuppressTitleCompletionForFreshHook(decision.rawTitle, activeHookStatus)) {
        // Hooks retain active-turn authority while display titles change; stale idle frames cannot precede hook done.
        session.agentCompletionCoordinator.observeTitle(decision.rawTitle)
      }
    }
    if (!session.hasConsideredInitialCacheTimerSeed) {
      session.hasConsideredInitialCacheTimerSeed = true
      const state = useAppStore.getState()
      const initialEntry = resolveInitialTitleCacheTimerEntry({
        rawTitle,
        allowInitialIdleSeed: session.allowInitialIdleCacheSeed,
        existingEntry: state.cacheTimerByKey[session.cacheKey],
        activeHookStatus: state.agentStatusByPaneKey.get(session.cacheKey)
      })
      if (initialEntry !== null) {
        session.deps.setCacheTimerStartedAt(session.cacheKey, initialEntry)
      }
    }
  }
}
