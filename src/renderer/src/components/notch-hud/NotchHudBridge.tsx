import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useOwnerUsageRateLimits } from '@/components/status-bar/usage/use-owner-usage-rate-limits'
import { useUsageMachine } from '@/components/status-bar/usage/use-usage-host-options'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { subscribeToBotChanges } from '@/lib/bot-catalog'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { revealDashboardAgent } from '@/components/dashboard/navigation/reveal-dashboard-agent'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { buildNotchHudState, nextNotchHudUpdateAt } from './notch-hud-snapshot'
import { notchHudIcon } from './notch-hud-icons'

function scheduleBoundary(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
  return setTimeout(callback, delay)
}

/**
 * Publishes the sidebar's live agent and usage state to the native notch helper, and turns its
 * open-session action into the same pane reveal a sidebar click uses.
 */
export function NotchHudBridge(): React.JSX.Element | null {
  const enabled = useAppStoreKey('settings', (settings) => settings?.showNotchHud !== false)
  if (!enabled || getRendererAppPlatform() !== 'darwin' || isWebClientLocation()) {
    return null
  }
  return <NotchHudPublisher />
}

function NotchHudPublisher(): null {
  const localRateLimits = useAppStoreKey('rateLimits')
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const usageMachine = useUsageMachine(false)
  const ownerUsage = useOwnerUsageRateLimits(
    localRateLimits,
    usageMachine.pickedHostId,
    !statusBarVisible
  )
  const remoteOwned = ownerUsage.remoteOwner !== null
  const isWslOwner = ownerUsage.remoteOwner?.wslDistro !== undefined
  const ownerLabel = ownerUsage.remoteOwner?.label
  const usageRateLimits = ownerUsage.rateLimits
  const languageRevision = useUiLanguageRevision()

  useEffect(() => {
    if (!window.api.notchHud) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastJson = ''
    let boundaryTimer: ReturnType<typeof setTimeout> | null = null
    let active = true
    const resolvedIcons = new Map<string, string | null>()
    const pendingIcons = new Set<string>()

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
      const usage = { rateLimits: usageRateLimits, remoteOwned, isWslOwner, ownerLabel }
      const next = nextNotchHudUpdateAt(state, now, usage)
      if (next !== undefined) {
        boundaryTimer = scheduleBoundary(
          () => {
            boundaryTimer = null
            publish()
          },
          Math.min(next - now, 2_147_483_647)
        )
      }
      const snapshot = buildNotchHudState(state, usage)
      const applyIcon = (kind: 'agent' | 'provider', id: string): string | undefined => {
        const key = `${kind}:${id}`
        if (!resolvedIcons.has(key) && !pendingIcons.has(key)) {
          pendingIcons.add(key)
          void notchHudIcon(kind, id).then((icon) => {
            pendingIcons.delete(key)
            if (!active) {
              return
            }
            resolvedIcons.set(key, icon)
            schedule()
          })
        }
        return resolvedIcons.get(key) ?? undefined
      }
      for (const session of snapshot.sessions) {
        session.iconPng = applyIcon('agent', session.agent)
      }
      for (const usage of snapshot.usage) {
        usage.iconPng = applyIcon('provider', usage.provider)
      }
      const json = JSON.stringify(snapshot)
      if (json === lastJson) {
        return
      }
      lastJson = json
      window.api.notchHud.publish(snapshot)
    }
    const schedule = (): void => {
      if (timer == null) {
        timer = scheduleBoundary(() => {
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
      active = false
      stopStore()
      stopBots()
      if (timer != null) {
        clearTimeout(timer)
      }
      if (boundaryTimer != null) {
        clearTimeout(boundaryTimer)
      }
    }
  }, [languageRevision, usageRateLimits, remoteOwned, isWslOwner, ownerLabel])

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
