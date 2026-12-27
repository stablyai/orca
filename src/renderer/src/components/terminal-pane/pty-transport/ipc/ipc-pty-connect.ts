import { markFreshPtyDuringShutdown } from '../shutdown/pty-shutdown-data-suspension'
import { admitTerminalNoticeLifetime } from '@/store/terminals/retirement/terminal-notice-lifetime'
import { terminalLaunchFacts } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readTerminalSpawnDeferral } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { isRuntimeOwnedSshTargetId } from '../../../../../../shared/execution-host/execution-host'
import { getHostShellForProjectRuntime } from '../../../../../../shared/shell/launch/local-windows-terminal-runtime'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { wslBridgeOfflineRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { ensurePtyDispatcher } from '../delivery/pty-dispatcher'
import {
  clearConsumedPreHandlerPtyExit,
  currentPreHandlerPtySequence,
  discardPreHandlerPtyExitFromForeignIncarnation,
  discardPreHandlerPtyStateFromPriorIncarnation,
  hasPreHandlerPtyExit,
  isPreHandlerPtyStateDiscarded
} from '../delivery/pty-pre-handler-buffer'
import { projectIpcPtyConnectResult } from './ipc-pty-connect-result'
import { markTerminalProviderSessionLive } from '../../../terminal/provider-snapshots/terminal-provider-snapshot-revived-reask'
import { waitAtTerminalPtyPreSpawnE2EBarrier } from './terminal-pty-pre-spawn-e2e-barrier'
import type { IpcPtySessionHandlers } from './ipc-pty-session-handlers'
import { isSshSessionGoneError } from '../host-ownership/ssh-session-gone-verdict'
import { PaneAttachMissError, spawnIpcPty } from './ipc-pty-spawn-request'
import { rememberLocalPtyEffectiveShell } from './local-pty-effective-shell'
import { settleAgentLaunchPaneStart } from '@/lib/agent-session/launch/pane/agent-launch-pane-start'
import { isWindowsCodexRestartKeptRunning } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import type { IpcPtyTransportOptions, PtyConnectResult, PtyTransport } from '../pty-transport-types'

const SSH_PTY_CONNECTION_MISMATCH_MARKER = 'belongs to SSH connection'
const LOCAL_SESSION_NOT_FOUND = /Session not found: \S/

type PtyConnectOptions = Parameters<PtyTransport['connect']>[0]

type IpcPtyConnectContext = {
  transportOptions: IpcPtyTransportOptions
  handlers: IpcPtySessionHandlers
  isDestroyed: () => boolean
  /** True only for the one buffered exit consumed by this connect attempt. */
  isExpectedExitCurrent: () => boolean
  ownsPtyId: (id: string) => boolean
  handleExplicitlyClosedConnect?: (id: string) => boolean
  bind: (id: string) => void
  noteEffectiveShell?: (shell: string) => void
  isCurrent: (id: string) => boolean
  setCallbacks: (callbacks: PtyConnectOptions['callbacks']) => void
  getCallbacks: () => PtyConnectOptions['callbacks']
}

export async function connectIpcPty(
  options: PtyConnectOptions,
  context: IpcPtyConnectContext
): Promise<void | string | PtyConnectResult> {
  const { transportOptions, handlers } = context
  const { onPtySpawn, retainDisposedSpawn } = transportOptions
  context.setCallbacks(options.callbacks)
  ensurePtyDispatcher()

  if (context.isDestroyed()) {
    return
  }
  if (
    options.sessionId &&
    !options.verifyPreHandlerExitIncarnation &&
    hasPreHandlerPtyExit(options.sessionId)
  ) {
    context.bind(options.sessionId)
    handlers.registerData(options.sessionId)
    if (context.isDestroyed()) {
      return
    }
    handlers.registerExit(options.sessionId)
    if (!context.isExpectedExitCurrent()) {
      return
    }
    return { id: options.sessionId, exitedBeforeAttach: true }
  }

  const admittedSessionId =
    options.sessionId && !isPreHandlerPtyStateDiscarded(options.sessionId)
      ? options.sessionId
      : undefined
  if (admittedSessionId) {
    clearConsumedPreHandlerPtyExit(admittedSessionId)
  }

  try {
    const preSpawnBarrier = waitAtTerminalPtyPreSpawnE2EBarrier()
    if (preSpawnBarrier) {
      await preSpawnBarrier
      if (context.isDestroyed()) {
        return
      }
    }
    if (options.shouldContinue && !options.shouldContinue()) {
      return
    }
    // Fence before spawning: redeployed relays recycle IDs, so earlier buffered state belongs to a previous PTY lifetime.
    const priorIncarnationFence = currentPreHandlerPtySequence()
    const spawnResult = await spawnIpcPty(transportOptions, options, admittedSessionId)
    // A remount can attach before the original transport publishes its lifetime.
    if (!spawnResult.isReattach) {
      markFreshPtyDuringShutdown(spawnResult.id)
    }
    settleAgentLaunchPaneStart(transportOptions.tabId, transportOptions.leafId, spawnResult.id)
    // Any resolved spawn or cold restore is live under this id, even if this transport was destroyed meanwhile.
    markTerminalProviderSessionLive(spawnResult.id)
    const retireDisposedFreshSpawn = async (): Promise<void> => {
      if (context.handleExplicitlyClosedConnect?.(spawnResult.id)) {
        return
      }
      // A newer generation may already own a recycled id; an id-only kill would retire its PTY.
      if (spawnResult.isReattach || spawnResult.coldRestore || context.ownsPtyId(spawnResult.id)) {
        return
      }
      // A disposed transport can have a successor that still owns this PTY (#11003).
      if (retainDisposedSpawn?.() !== true) {
        await window.api.pty.kill(spawnResult.id)
      }
    }

    if (context.isDestroyed()) {
      await retireDisposedFreshSpawn()
      return
    }
    if (spawnResult.isReattach && !admittedSessionId) {
      context.getCallbacks().onReattachDetermined?.()
      if (context.isDestroyed()) {
        await retireDisposedFreshSpawn()
        return
      }
    }

    // Drop foreign-incarnation exits for fresh and restored sessions alike; identity proves they cannot belong to this attachment.
    discardPreHandlerPtyExitFromForeignIncarnation(spawnResult.id, spawnResult.incarnationId)
    if (!admittedSessionId && !spawnResult.isReattach && !spawnResult.coldRestore) {
      // Only fresh spawns discard pre-request state; reattach deliberately re-owns a pre-existing ID and needs its real buffered exit.
      discardPreHandlerPtyStateFromPriorIncarnation(spawnResult.id, priorIncarnationFence)
    }
    const isWindows = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows')
    const resolvedShell =
      spawnResult.effectiveShellOverride ??
      (spawnResult.wslDistro
        ? 'wsl.exe'
        : isWindows && spawnResult.wslDistro === null
          ? // Null proves only that the shell is not WSL; main forgets which one across a restart.
            getHostShellForProjectRuntime(
              transportOptions.shellOverride,
              transportOptions.localEffectiveShell
            )
          : undefined)
    if (resolvedShell) {
      context.noteEffectiveShell?.(resolvedShell)
      if (!transportOptions.connectionId) {
        rememberLocalPtyEffectiveShell(spawnResult.id, resolvedShell)
      }
    }
    context.bind(spawnResult.id)
    if (!spawnResult.isReattach && !spawnResult.coldRestore) {
      // Older hosts and late or changed measurements still need a resize.
      if (!isWindows && !transportOptions.connectionId && options.cols && options.rows) {
        const cell = transportOptions.getCellSize?.()
        if (
          cell &&
          (spawnResult.appliedCell?.width !== cell.width ||
            spawnResult.appliedCell.height !== cell.height)
        ) {
          window.api.pty.resize(spawnResult.id, options.cols, options.rows, cell)
        }
      }
      onPtySpawn?.(spawnResult.id)
      if (context.isDestroyed()) {
        return
      }
    }
    handlers.registerData(spawnResult.id)
    if (context.isDestroyed()) {
      return
    }
    if (!hasPreHandlerPtyExit(spawnResult.id, spawnResult.incarnationId)) {
      admitTerminalNoticeLifetime(spawnResult.id, {
        incarnationId: spawnResult.incarnationId,
        reattached:
          admittedSessionId === spawnResult.id &&
          spawnResult.isReattach === true &&
          !spawnResult.coldRestore,
        fresh: !admittedSessionId && !spawnResult.isReattach && !spawnResult.coldRestore
      })
    }
    const exitedBeforeAttach = handlers.registerExit(spawnResult.id, spawnResult.incarnationId)
    if (exitedBeforeAttach) {
      if (!context.isExpectedExitCurrent()) {
        return
      }
      return {
        ...terminalLaunchFacts(spawnResult),
        id: spawnResult.id,
        exitedBeforeAttach: true,
        // Why kept: a shell that replaced a resume and then exited never resumed the agent, and a
        // refused plan must still not be registered or consume the saved session.
        ...(spawnResult.agentResumeUnavailable ? { agentResumeUnavailable: true as const } : {}),
        ...(spawnResult.agentResumeRefused
          ? { agentResumeRefused: spawnResult.agentResumeRefused }
          : {})
      }
    }
    if (context.isDestroyed()) {
      return
    }
    if (!context.isCurrent(spawnResult.id)) {
      return
    }

    context.getCallbacks().onConnect?.()
    if (context.isDestroyed() || !context.isCurrent(spawnResult.id)) {
      return
    }
    context.getCallbacks().onStatus?.('shell')
    if (context.isDestroyed() || !context.isCurrent(spawnResult.id)) {
      return
    }
    return projectIpcPtyConnectResult(spawnResult)
  } catch (error) {
    settleAgentLaunchPaneStart(transportOptions.tabId, transportOptions.leafId, null)
    // The caller already has main's answer for an attach that found nothing.
    if (error instanceof PaneAttachMissError) {
      return
    }
    const message = readIpcErrorDetail(error) ?? errorMessage(error)
    // The previous PTY was never stopped, so the restart caller must reconnect it instead of
    // treating this as a terminal error.
    if (isWindowsCodexRestartKeptRunning(message)) {
      throw error
    }
    if (context.isDestroyed()) {
      return
    }
    return handleConnectError(error, options, context)
  }
}

function handleConnectError(
  error: unknown,
  options: PtyConnectOptions,
  context: IpcPtyConnectContext
): PtyConnectResult | undefined {
  const { connectionId } = context.transportOptions
  // Unclamped: host diagnoses put the remedy on later lines, and the pane toast renders them all.
  const message = readIpcErrorDetail(error) ?? errorMessage(error)
  if (connectionId && options.sessionId && isSshSessionGoneError(message)) {
    return { id: options.sessionId, sessionExpired: true }
  }
  // The local daemon's SessionNotFoundError: the pane respawns either way, so it needs no toast.
  if (!connectionId && options.sessionId && LOCAL_SESSION_NOT_FOUND.test(message)) {
    return { id: options.sessionId, sessionExpired: true }
  }
  if (message.includes('was explicitly killed')) {
    return undefined
  }
  const deferral = readTerminalSpawnDeferral(message)
  if (deferral) {
    context.getCallbacks().onSpawnDeferred?.(deferral)
    return undefined
  }
  if (connectionId && options.sessionId && message.includes(SSH_PTY_CONNECTION_MISMATCH_MARKER)) {
    // An unaddressable cross-connection ID is unverifiable, not expired; reattach recovery avoids cold-resuming a second agent onto a live transcript (docs/agents-md-refs/ssh-execution-boundary.md).
    return undefined
  }
  if (connectionId && message.includes('No PTY provider for connection')) {
    if (!isRuntimeOwnedSshTargetId(connectionId)) {
      context
        .getCallbacks()
        .onError?.('SSH connection is not active. Use the reconnect dialog or Settings to connect.')
    }
  } else {
    // Coded: the offline strip and the toast know this refusal by its code, and the toast translates it.
    context.getCallbacks().onError?.(wslBridgeOfflineRefusal(error) ? errorMessage(error) : message)
  }
  return undefined
}
