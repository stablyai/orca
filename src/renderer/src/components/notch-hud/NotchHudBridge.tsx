import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { subscribeToBotChanges } from '@/lib/bot-catalog'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { revealDashboardAgent } from '@/components/dashboard/navigation/reveal-dashboard-agent'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { buildNotchHudState, nextNotchHudUpdateAt } from './notch-hud-snapshot'

function scheduleBoundary(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
  return setTimeout(callback, delay)
}

/**
 * Publishes the sidebar's live agent and usage state to the native notch helper, and turns its
 * open-session action into the same pane reveal a sidebar click uses.
 */
export function NotchHudBridge(): null {
  const languageRevision = useUiLanguageRevision()

  useEffect(() => {
    if (!window.api.notchHud) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastJson = ''
    let boundaryTimer: ReturnType<typeof setTimeout> | null = null

    const publish = (): void => {
      const state = useAppStore.getState()
      if (state.settings?.showNotchHud === false) {
        // Clear memoized payload so re-enabling the setting always republishes immediately.
        lastJson = ''
        if (boundaryTimer != null) {
          clearTimeout(boundaryTimer)
          boundaryTimer = null
        }
        return
      }
      if (boundaryTimer != null) {
        clearTimeout(boundaryTimer)
      }
      const now = Date.now()
      const next = nextNotchHudUpdateAt(state, now)
      if (next !== undefined) {
        boundaryTimer = scheduleBoundary(
          () => {
            boundaryTimer = null
            publish()
          },
          Math.min(next - now, 2_147_483_647)
        )
      }
      const snapshot = buildNotchHudState(state)
      const json = JSON.stringify(snapshot)
      if (json === lastJson) {
        return
      }
      lastJson = json
      window.api.notchHud.publish(snapshot)
    }
    const schedule = (): void => {
      if (timer == null) {
        timer = setTimeout(() => {
          timer = null
          publish()
        }, 120)
      }
    }
    const stopStore = subscribeAppStoreKeys(
      [
        'agentStatusByPaneKey',
        'settings',
        'rateLimits',
        'statusBarItems',
        'detectedAgentIds',
        'usagePercentageDisplay',
        'worktreesByRepo',
        'folderWorkspaces',
        'detectedWorktreesByRepo',
        'floatingWorkspacePath',
        'repos',
        'projectGroups',
        'activeWorktreeId',
        'activeWorkspaceExecutionHostId',
        'restoredRuntimeHostIdByWorkspaceSessionKey',
        'runtimeEnvironmentCatalogHydrated',
        'runtimeEnvironments'
      ],
      schedule
    )
    const stopBots = subscribeToBotChanges(schedule)
    publish()
    return () => {
      stopStore()
      stopBots()
      if (timer != null) {
        clearTimeout(timer)
      }
      if (boundaryTimer != null) {
        clearTimeout(boundaryTimer)
      }
    }
  }, [languageRevision])

  useEffect(() => {
    if (!window.api.notchHud) {
      return
    }
    return window.api.notchHud.onAction((action) => {
      if (action.type !== 'action') {
        return
      }
      if (action.action === 'open-settings') {
        const state = useAppStore.getState()
        state.openSettingsTarget({ pane: 'appearance', repoId: null })
        state.openSettingsPage()
        return
      }
      if (action.action === 'open-usage') {
        const state = useAppStore.getState()
        state.openSettingsTarget({ pane: 'accounts', repoId: null })
        state.openSettingsPage()
        return
      }
      if (action.action !== 'open-session' || !action.id) {
        return
      }
      const state = useAppStore.getState()
      const entry = state.agentStatusByPaneKey.get(action.id)
      const worktreeId = entry?.worktreeId
      const separator = action.id.indexOf(':')
      if (!worktreeId || separator === -1) {
        return
      }
      const worktree = findKnownWorktreeById(state, worktreeId)
      const sessionId = chatPaneKeySessionId(action.id)
      const tab =
        sessionId === null
          ? undefined
          : state.unifiedTabsByWorktree[worktreeId]?.find(
              (candidate) =>
                candidate.contentType === 'agent-session' && candidate.entityId === sessionId
            )
      if (sessionId !== null && !tab) {
        return
      }
      revealDashboardAgent({
        repoId: worktree?.repoId ?? getRepoIdFromWorktreeId(worktreeId),
        worktreeId,
        tabId: tab?.id ?? action.id.slice(0, separator),
        leafId: sessionId === null ? action.id.slice(separator + 1) || null : null,
        executionHostId: worktree?.hostId ?? undefined
      })
    })
  }, [])

  return null
}
