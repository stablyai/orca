import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import {
  adoptMainBinding,
  showPaneStartFailure,
  waitsForMainPaneStart
} from '../spawn/main-pane-start-wait'
import { armHeldPaneStartRetry } from '../spawn/main-pane-start-request'
import type { MainPaneStartSession } from '../spawn/main-pane-start-request-session'
import { resolveTerminalTabId } from '../terminal-tab-id'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'

const ROUTED_RESTART_BIND_TIMEOUT_MS = 10_000

export function reattachRoutedPaneAfterStart(
  session: DeferredSessionReattachConnectSession &
    MainPaneStartSession &
    Pick<ConnectPanePtySession, 'resetFreshSpawnFollowOutput'>,
  replacedPtyId: string | null
): void {
  const attach = (): void => {
    if (session.disposed) {
      return
    }
    adoptMainBinding(session, useAppStore.getState())
    const ptyId = session.deps.restoredPtyIdByLeafId?.[session.pane.leafId] ?? null
    if (ptyId && ptyId !== replacedPtyId) {
      session.resetFreshSpawnFollowOutput()
      startDeferredSessionReattach(session, ptyId, { afterMainStart: true })
      return
    }
    let settled = false
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      unsubscribe()
      const idx = session.waitTeardowns.indexOf(teardown)
      if (idx !== -1) {
        session.waitTeardowns.splice(idx, 1)
      }
    }
    const teardown = (): void => finish()
    const unsubscribe = subscribeAppStoreKeys(
      ['terminalLayoutsByTabId', 'terminalPaneStartsByPaneKey'],
      () => {
        const state = useAppStore.getState()
        const tabId = resolveTerminalTabId(state, session.deps.tabId)
        const nextPtyId =
          state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId] ?? null
        const start = state.terminalPaneStartsByPaneKey[session.cacheKey]
        const status = start?.status
        if (status === 'failed') {
          finish()
          attachAfterStart()
          return
        }
        if (
          !nextPtyId ||
          nextPtyId === replacedPtyId ||
          status === 'starting' ||
          status === 'resuming'
        ) {
          return
        }
        finish()
        if (!session.disposed) {
          adoptMainBinding(session, state)
          session.resetFreshSpawnFollowOutput()
          startDeferredSessionReattach(session, nextPtyId, { afterMainStart: true })
        }
      }
    )
    // Bound wait so a restart whose replacement handle never arrives surfaces a failure instead of hanging blank.
    const timeout = setTimeout(() => {
      finish()
      showPaneStartFailure(session, 'terminal_not_started')
    }, ROUTED_RESTART_BIND_TIMEOUT_MS)
    session.waitTeardowns.push(teardown)
  }
  // A failed start shows why, offers its retry and still attaches once a later start binds.
  const attachAfterStart = (): void => {
    const armRetry = (reason?: string): void => armHeldPaneStartRetry(session, reason)
    if (!waitsForMainPaneStart(session, attach, armRetry)) {
      attach()
    }
  }
  attachAfterStart()
}
