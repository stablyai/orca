import type { RefObject } from 'react'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileTerminalDiagnostics } from '../session/mobile-terminal-diagnostics'
import type { TerminalResumeState } from '../session/streaming/terminal-stream-resume'
import {
  TerminalForegroundRecoveryCoordinator,
  type TerminalForegroundRecoveryIntent,
  type TerminalRecoveryBufferMode
} from './terminal-foreground-recovery-coordinator'
import type { TerminalWebViewHandle } from './terminal-webview-contract'

export {
  TerminalForegroundRecoveryCoordinator,
  type TerminalForegroundRecoveryIntent,
  type TerminalRecoveryBufferMode
}

export const TERMINAL_FOREGROUND_RECOVERY_DELAY_MS = 120
export const TERMINAL_SUBSCRIBE_REPLAY_END_CAPABILITY = 'terminal.subscribe-replay-end.v1'

export type TerminalForegroundRecoveryOutcome = 'recovered' | 'repainted' | 'deferred' | 'skipped'

export type TerminalForegroundRecoveryOptions = {
  activeHandleRef: RefObject<string | null>
  visibleTerminalHandlesRef?: RefObject<readonly string[]>
  terminalRefs: RefObject<Map<string, TerminalWebViewHandle>>
  terminalUnsubsRef?: RefObject<Map<string, () => void>>
  initializedHandlesRef: RefObject<Set<string>>
  terminalResume: TerminalResumeState
  connStateRef: RefObject<ConnectionState>
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string) => void
  schedule: (fn: () => void, ms: number) => void
  delayMs?: number
  routeScope?: string
  hostReplayEndSupported?: boolean
  coordinator?: TerminalForegroundRecoveryCoordinator
  diagnostics?: MobileTerminalDiagnostics
}

export function shouldRecoverTerminalOnAppStateChange(
  previousState: string | null | undefined,
  nextState: string,
  platform: string
): boolean {
  return (
    (platform === 'ios' || platform === 'web') &&
    nextState === 'active' &&
    (previousState === 'background' || previousState === 'inactive')
  )
}

function resolveVisibleHandles(options: TerminalForegroundRecoveryOptions): readonly string[] {
  return (
    options.visibleTerminalHandlesRef?.current ??
    (options.activeHandleRef.current ? [options.activeHandleRef.current] : [])
  )
}

function isHandleStillVisible(
  options: Pick<TerminalForegroundRecoveryOptions, 'activeHandleRef' | 'visibleTerminalHandlesRef'>,
  handle: string
): boolean {
  return options.visibleTerminalHandlesRef
    ? options.visibleTerminalHandlesRef.current.includes(handle)
    : options.activeHandleRef.current === handle
}

export function recoverActiveTerminalAfterForeground(
  options: TerminalForegroundRecoveryOptions
): TerminalForegroundRecoveryOutcome {
  const {
    terminalRefs,
    terminalUnsubsRef,
    initializedHandlesRef,
    terminalResume,
    connStateRef,
    unsubscribeTerminal,
    subscribeToTerminal,
    schedule,
    delayMs = TERMINAL_FOREGROUND_RECOVERY_DELAY_MS,
    routeScope = 'default',
    hostReplayEndSupported = false,
    coordinator,
    diagnostics
  } = options

  coordinator?.syncRouteScope(routeScope, terminalResume)

  const mountedHandles = Array.from(terminalRefs.current.keys())
  const initializedMountedHandles = Array.from(initializedHandlesRef.current).filter((handle) =>
    terminalRefs.current.has(handle)
  )
  const visible = resolveVisibleHandles(options)
  const candidates = visible.filter(
    (handle) =>
      terminalRefs.current.has(handle) &&
      (initializedMountedHandles.includes(handle) ||
        terminalResume.isCatchingUp(handle) ||
        terminalResume.hasPosition(handle) ||
        coordinator?.getIntent(handle) !== undefined)
  )

  // Drop stale cursors on non-visible handles whose separate WebView backing store was not proven intact.
  for (const mountedHandle of mountedHandles) {
    if (candidates.includes(mountedHandle)) {
      continue
    }
    const mountedRef = terminalRefs.current.get(mountedHandle)
    if (mountedRef?.hasIntactBuffer?.() !== true) {
      terminalResume.forget(mountedHandle)
      initializedHandlesRef.current.delete(mountedHandle)
    }
  }

  if (initializedMountedHandles.length === 0 && candidates.length === 0) {
    if (!coordinator) {
      terminalResume.forget()
    }
    return connStateRef.current === 'connected' ? 'skipped' : 'deferred'
  }

  let anyRepainted = false
  let anySubscribing = false
  let anyDeferred = false

  for (const handle of candidates) {
    const ref = terminalRefs.current.get(handle)
    const intactBuffer = ref?.hasIntactBuffer?.() === true
    const streamActive =
      terminalUnsubsRef?.current.has(handle) === true && connStateRef.current === 'connected'
    const existingIntent = coordinator?.getIntent(handle)

    if (intactBuffer && streamActive && !existingIntent) {
      ref?.repaintSurface?.()
      anyRepainted = true
      diagnostics?.foregroundRecovery({
        handle,
        routeScope,
        connState: connStateRef.current,
        bufferMode: 'repaint-only',
        outcomeBefore: 'live-intact',
        outcomeAfter: 'repainted',
        generation: ref?.currentGeneration?.() ?? null
      })
      continue
    }

    const canReplay =
      intactBuffer &&
      hostReplayEndSupported &&
      existingIntent?.bufferMode !== 'full-snapshot' &&
      (terminalResume.hasPosition(handle) || terminalResume.canResume(handle))

    if (canReplay) {
      if (terminalUnsubsRef?.current.has(handle)) {
        unsubscribeTerminal(handle)
      }
      if (!terminalResume.hasPosition(handle)) {
        terminalResume.forget(handle)
        initializedHandlesRef.current.delete(handle)
        coordinator?.armIntent(handle, routeScope, 'full-snapshot')
      } else {
        coordinator?.armIntent(handle, routeScope, 'replay')
      }
    } else {
      unsubscribeTerminal(handle)
      terminalResume.forget(handle)
      initializedHandlesRef.current.delete(handle)
      coordinator?.armIntent(handle, routeScope, 'full-snapshot')
    }

    const intent = coordinator?.getIntent(handle)
    const bufferMode = intent?.bufferMode ?? 'full-snapshot'

    if (connStateRef.current !== 'connected') {
      anyDeferred = true
      diagnostics?.foregroundRecovery({
        handle,
        routeScope,
        connState: connStateRef.current,
        bufferMode,
        outcomeBefore: 'disconnected',
        outcomeAfter: 'deferred'
      })
      continue
    }

    anySubscribing = true
    if (intent) {
      intent.scheduled = true
    }
    diagnostics?.foregroundRecovery({
      handle,
      routeScope,
      connState: connStateRef.current,
      bufferMode,
      outcomeBefore: 'recovering',
      outcomeAfter: 'scheduled'
    })
    schedule(() => {
      const currentIntent = coordinator?.getIntent(handle)
      if (coordinator && (!currentIntent || currentIntent.routeScope !== routeScope)) {
        return
      }
      if (!terminalRefs.current.has(handle) || !isHandleStillVisible(options, handle)) {
        coordinator?.cancelHandle(handle, terminalResume)
        return
      }
      if (connStateRef.current !== 'connected') {
        if (currentIntent) {
          currentIntent.scheduled = false
        }
        return
      }
      if (currentIntent) {
        currentIntent.scheduled = false
      }
      subscribeToTerminal(handle)
    }, delayMs)
  }

  if (anyDeferred && !anySubscribing) {
    return 'deferred'
  }
  if (anySubscribing) {
    return 'recovered'
  }
  return anyRepainted ? 'repainted' : 'skipped'
}

export function retryPendingTerminalForegroundRecovery(
  options: TerminalForegroundRecoveryOptions
): boolean {
  const {
    coordinator,
    routeScope = 'default',
    connStateRef,
    terminalRefs,
    terminalResume
  } = options
  if (!coordinator || connStateRef.current !== 'connected') {
    return false
  }
  coordinator.syncRouteScope(routeScope, terminalResume)
  const pending = coordinator.pendingHandles(routeScope)
  if (pending.length === 0) {
    return false
  }
  let retried = false
  for (const handle of pending) {
    if (!terminalRefs.current.has(handle)) {
      coordinator.cancelHandle(handle, terminalResume)
      continue
    }
    if (!isHandleStillVisible(options, handle)) {
      continue
    }
    const intent = coordinator.getIntent(handle)
    if (intent?.scheduled) {
      continue
    }
    if (!options.hostReplayEndSupported && intent?.bufferMode === 'replay') {
      coordinator.escalateToFullSnapshot(handle, terminalResume)
    }
    options.subscribeToTerminal(handle)
    retried = true
  }
  return retried
}
