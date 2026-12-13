import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { applyAgentCliCheckAnswer as merge } from '@/store/slices/runtime-host-updates/agent-cli-update-check-scope'
import { useEffect } from 'react'
import { resolveAgentCliUpdateMode } from '../../../../shared/updater/agent-cli-update-mode'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'

const LOCAL_TARGET = { kind: 'local' } as const
// Defer background CLI update probes past initial launch so they do not spike startup memory/CPU.
const STARTUP_CHECK_DELAY_MS = 15_000
// Matches the host's hourly release cache so long-running windows discover new CLIs without restart.
const PERIODIC_CHECK_INTERVAL_MS = 60 * 60_000

/** The visible desktop owns scheduled checks even when its status bar is hidden. */
export function useLocalAgentCliUpdateCheck(): void {
  const settingsLoaded = useAppStore((s) => s.settings !== null)
  const mode = useAppStore((s) => resolveAgentCliUpdateMode(s.settings))
  const connected = useAppStore((s) => s.settings?.agentCliAutoUpdateScope === 'connected')
  const enabled = mode !== 'off'
  const auto = mode === 'auto' && !isPairedWebClientWindow()
  useEffect(() => {
    if (auto && window.api?.agentCliAutoUpdate) {
      return appStoreActions.followAgentCliAutoUpdate()
    }
    return undefined
  }, [auto])
  const checkAgentCliUpdates = appStoreActions.checkAgentCliUpdates
  const clearAgentCliUpdates = appStoreActions.clearAgentCliUpdates
  useEffect(() => {
    if (!settingsLoaded) {
      return
    }
    if (!enabled) {
      clearAgentCliUpdates()
      return
    }
    let active = true
    const statuses = runtimeStatusSubscriptionsFor(useAppStore)
    const liveHosts = () =>
      useAppStore.getState().runtimeEnvironments.flatMap(({ id: environmentId }) => {
        const entry = statuses.readStatuses().get(environmentId)
        const snapshot = entry?.snapshot
        if (
          !entry?.status ||
          snapshot?.verification !== 'verified' ||
          snapshot.sharedHost ||
          snapshot.transport !== 'ready' ||
          statuses.getConnectionSnapshot(environmentId) !== 'connected'
        ) {
          return []
        }
        const { pairingRevision } = snapshot
        const { runtimeId } = entry.status
        const connectionGeneration = entry.connectionGeneration ?? 0
        return [{ environmentId, runtimeId, pairingRevision, connectionGeneration }]
      })
    let running = false
    let queued = false
    let previous = ''
    function evaluate(onlyChanged = false) {
      if (active && document.visibilityState !== 'hidden') {
        const hosts = connected ? liveHosts() : []
        const key = JSON.stringify(hosts)
        if (onlyChanged && key === previous) {
          return
        }
        previous = key
        if (connected && running) {
          queued = true
          return
        }
        running = true
        const start = Date.now()
        void window.api?.agentCliAutoUpdate
          ?.evaluate(hosts)
          .then((rows) => {
            if (!active || !rows?.length) {
              return
            }
            const agentCliUpdates = new Map(useAppStore.getState().agentCliUpdates)
            const current = new Map(liveHosts().map((h) => [h.environmentId, h]))
            const agentCliBatch = rows.flatMap(({ offers, ...row }) => {
              const id = row.environmentId
              const host = current.get(id)
              if (
                id &&
                (host?.runtimeId !== row.runtimeId ||
                  host.pairingRevision !== row.pairingRevision ||
                  host.connectionGeneration !== row.connectionGeneration)
              ) {
                return []
              }
              if (offers) {
                const prior = agentCliUpdates.get(id) ?? { updates: [], runs: {} }
                const { updates, current, channelLags = [] } = offers
                const answer = merge(
                  prior,
                  updates,
                  channelLags,
                  current,
                  new Set(['claude']),
                  start
                )
                agentCliUpdates.set(id, answer)
              }
              return [row]
            })
            if (agentCliBatch.length) {
              useAppStore.setState({ agentCliUpdates, agentCliBatch: agentCliBatch.slice(0, 256) })
            }
          })
          .catch((error) => console.warn('[agent-cli-update] Evaluation failed', error))
          .finally(() => {
            running = false
            if (queued) {
              queued = false
              evaluate()
            }
          })
      }
    }
    let pending = 0
    const schedule = () => {
      clearTimeout(pending)
      if (document.visibilityState !== 'hidden') {
        pending = window.setTimeout(() => evaluate(true), 500)
      }
    }
    const stop = auto && connected ? statuses.subscribeStatuses(schedule) : undefined
    if (auto) {
      document.addEventListener('visibilitychange', schedule)
      schedule()
    }
    let stopInterval: (() => void) | null = null
    const timer = window.setTimeout(() => {
      stopInterval = installWindowVisibilityInterval({
        run: () => {
          if (auto) {
            void checkAgentCliUpdates(LOCAL_TARGET, evaluate)
          } else {
            void checkAgentCliUpdates(LOCAL_TARGET)
          }
        },
        intervalMs: PERIODIC_CHECK_INTERVAL_MS
      })
    }, STARTUP_CHECK_DELAY_MS)
    return () => {
      active = false
      stop?.()
      document.removeEventListener('visibilitychange', schedule)
      clearTimeout(pending)
      window.clearTimeout(timer)
      stopInterval?.()
    }
  }, [checkAgentCliUpdates, clearAgentCliUpdates, enabled, settingsLoaded, auto, connected])
}
