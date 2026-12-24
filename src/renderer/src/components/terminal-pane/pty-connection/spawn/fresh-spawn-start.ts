import { applyTerminalLaunchResult } from '../startup/terminal-launch-result-policy'
import { armPaneOwnerRetry, isPaneOwnerRefusal } from '../host-ownership/pane-owner-recovery'
import type { SpawnDeferralReason } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { useAppStore } from '@/store/index'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { hasPtySerializer } from '../../snapshots/pty-buffer-serializer'
import { writeTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'

import { settleSpawnThatLeftPaneUnbound } from './unbound-pane-spawn-recovery'
import { STARTUP_CWD_FALLBACK_NOTICE } from '../../../../../../shared/shell/launch/startup-cwd-fallback'
import { pendingSpawnByPaneKey, pendingSpawnGenerationByPaneKey } from './pending-pane-spawn'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import { toProcessExitStartup } from '../startup/process-exit-startup'
import { runPaneResumeAttempt } from '../startup/in-place-resume-hold'
import type {
  PendingStartupCommand,
  FreshSpawnOptions,
  ColdRestoreAgentResumeStartup
} from '../startup/fresh-spawn-types'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { findTerminalTabForPane } from '../terminal-tab-id'
import { releaseDeferredCwdFence } from './deferred-spawn-release'
import { mainRunsPaneStart } from './main-starts-pane'
import { isClosedPaneRefusal } from '../../../../../../shared/workspace-layout/closed-pane-spawn-refusal'
import * as codexRestart from '@/lib/agent-session/accounts/windows-codex-restart-refusal'
import { settleKeptCodexRestartPty } from './kept-codex-restart-settle'

export function bindStartFreshSpawn(session: ConnectPanePtySession): void {
  const startFreshSpawn = (
    startupOverride?: PendingStartupCommand | null,
    options: FreshSpawnOptions = {}
  ): Promise<string | null> => {
    const effectiveStartup = startupOverride === undefined ? session.paneStartup : startupOverride
    if (mainRunsPaneStart(session.cacheKey)) {
      // Unreachable: a pane main starts only attaches. A start here would run its startup twice.
      console.error('[terminal] refused a window start of a pane main starts', session.cacheKey)
      return Promise.resolve(null)
    }
    const deleting = useAppStore.getState().deleteStateByWorktreeId?.[session.deps.worktreeId]
    if (effectiveStartup?.resumeSource?.cancelled || hasWorktreeTeardownStarted(deleting)) {
      // Cancelled starts and removed workspaces must release ownership without reconnecting.
      releaseDeferredCwdFence(session)
      return Promise.resolve(null)
    }
    session.authoritativeReattachGeneration += 1
    // Every connect creates/rebinds ownership; legacy replies lacking incarnationId cannot inherit the old fence.
    session.remotePtyIncarnationId = null
    session.clearPaneMode2031State()
    session.clearHiddenOutputRestoreState()
    // Cancelled replay can retain isUserScrolling; replacement shells must start following output.
    session.resetFreshSpawnFollowOutput()
    // Fresh processes cannot inherit the previous TUI’s screen or mouse/Kitty modes.
    session.groundInputModesForNewProcess()
    session.prepareFreshShellViewportForSpawn(options)
    const coldRestoreOverride =
      startupOverride && 'launchConfig' in startupOverride
        ? (startupOverride as ColdRestoreAgentResumeStartup)
        : null
    // Declare before spawn to suppress daemon seeding; ordered Electron IPC needs no await, and the captured generation later settles/clears ownership (docs/mobile-prefer-renderer-scrollback.md).
    const preSignalPromise = session.runtimeEnvironmentId
      ? Promise.resolve(null)
      : window.api.pty.declarePendingPaneSerializer(session.cacheKey).catch(() => null)
    const clearPreSignaledSerializer = (): void => {
      // Slow serializer declarations must not block successor spawns; finish disposed pre-bind cleanup independently.
      void preSignalPromise.then((gen) =>
        typeof gen === 'number'
          ? window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
          : undefined
      )
    }

    session.transportConnectInFlightSince = Date.now()
    session.pendingSpawnDeferral = null
    const visibleAtSpawn = session.deps.isVisibleRef.current === true
    let ownerRefused = false
    let paneClosed = false
    let claimedReplacedPtyId: string | null = null
    let keptReplacedPtyId: string | null = null
    const activeStartup = coldRestoreOverride ?? effectiveStartup
    const outputCallbacks = session.captureTransportOutputCallbacks(
      (message: string) => {
        if (isClosedPaneRefusal(message)) {
          paneClosed = true
          return
        }
        if (options.onPassiveWslHold?.(message)) {
          return
        }
        ownerRefused ||= isPaneOwnerRefusal(message)
        paneClosed ||= codexRestart.handleWindowsCodexRestartError(
          message,
          claimedReplacedPtyId,
          session,
          () => (keptReplacedPtyId = claimedReplacedPtyId)
        )
      },
      toProcessExitStartup(activeStartup),
      activeStartup
    )
    const cleanupUnbound = (): void => {
      releaseDeferredCwdFence(session)
      clearPreSignaledSerializer()
      session.finishReattachLiveDataDeferral(false, outputCallbacks.generation)
      if (session.paneStartup?.launchConfig || coldRestoreOverride) {
        session.clearRegisteredStartupLaunchConfig(activeStartup)
      }
    }
    const restoreKept = (id: string) =>
      settleKeptCodexRestartPty(session, id, outputCallbacks.generation, cleanupUnbound)
    const { cols, rows } = session.pane.terminal
    const spawnedRaw = session.transport.connect({
      url: '',
      cols,
      rows,
      // One writer per start: a pane that types its startup command itself doesn't also hand it to the shell.
      ...(startupOverride?.command &&
      session.pendingStartupCommand?.command !== startupOverride.command
        ? { command: startupOverride.command }
        : {}),
      ...(startupOverride?.env
        ? { env: session.mergeStartupEnvWithPaneIdentity(startupOverride.env) }
        : {}),
      ...(coldRestoreOverride
        ? {
            launchConfig: coldRestoreOverride.launchConfig,
            resumeProviderSession: coldRestoreOverride.resumeProviderSession,
            resumeOrigin: coldRestoreOverride.resumeOrigin,
            launchToken: coldRestoreOverride.launchToken,
            launchAgent: coldRestoreOverride.agent
          }
        : {}),
      ...(session.shouldDeclareHiddenAtSpawn() ? { initiallyHidden: true } : {}),
      ...(options.onPassiveWslHold ? { wslPassiveRestore: true as const } : {}),
      // Why: a restart swaps one live session for one, and main stops the old PTY before admission.
      resumeSpawnIntent:
        visibleAtSpawn || session.userRestart ? 'user-resume' : 'automatic-restore',
      ...(session.userRestart
        ? { claimReplacedPtyId: () => (claimedReplacedPtyId = session.claimPendingReplacedPtyId()) }
        : {}),
      shouldContinue: () =>
        !session.disposed &&
        (findTerminalTabForPane(useAppStore.getState(), session.deps.worktreeId, session.deps.tabId)
          ?.generation ?? 0) === session.tabGeneration,
      callbacks: outputCallbacks.callbacks
    })

    void Promise.resolve(spawnedRaw)
      .catch(() => null)
      .finally(() => (session.transportConnectInFlightSince = null))
    const trackedPromise: Promise<string | null> = Promise.resolve(spawnedRaw)
      .then(async (spawnedPtyId) => {
        if (keptReplacedPtyId) {
          return restoreKept(keptReplacedPtyId)
        }
        if (outputCallbacks.generation !== session.transportStreamGeneration) {
          session.finishReattachLiveDataDeferral(false, outputCallbacks.generation)
          clearPreSignaledSerializer()
          return null
        }
        const connectResult =
          spawnedPtyId && typeof spawnedPtyId === 'object' && 'id' in spawnedPtyId
            ? spawnedPtyId
            : null
        const resolvedPtyId =
          typeof spawnedPtyId === 'string'
            ? spawnedPtyId
            : (connectResult?.id ?? session.transport.getPtyId())
        const deferral: SpawnDeferralReason | null = resolvedPtyId
          ? null
          : session.pendingSpawnDeferral
        session.pendingSpawnDeferral = null
        if (deferral) {
          // Why before the launch-config cleanup below: a deferred launch is postponed, not dead.
          clearPreSignaledSerializer()
          session.finishReattachLiveDataDeferral(false, outputCallbacks.generation)
          session.enterSpawnDeferredSleep(deferral, startupOverride, options, visibleAtSpawn)
          return null
        }
        // Only the restart's deferred retries are the user's; a later wake is automatic again.
        session.userRestart = false
        // Legacy replies may omit incarnationId; remote evidence remains unverifiable until a stamped attach result.
        session.remotePtyIncarnationId = connectResult?.incarnationId ?? null
        session.noteBoundProcessIncarnation(connectResult?.incarnationId)
        if (connectResult?.isReattach) {
          if (
            session.pendingStartupCommand?.resumeSource === effectiveStartup?.resumeSource &&
            (effectiveStartup?.resumeSource ||
              session.pendingStartupCommand?.command === effectiveStartup?.command)
          ) {
            session.pendingStartupCommand = null
          }
          const accepted = await session.handleReattachResult(
            connectResult,
            null,
            coldRestoreOverride,
            outputCallbacks.generation,
            outputCallbacks.launchContext
          )
          session.finishReattachLiveDataDeferral(accepted, outputCallbacks.generation)
          const gen = await preSignalPromise
          if (accepted && resolvedPtyId && typeof gen === 'number') {
            void window.api.pty.settlePaneSerializer(session.cacheKey, gen).catch(() => {})
          } else if (typeof gen === 'number') {
            void window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
          }
          if (!accepted) {
            // A rejected reattach ends this spawn; nothing later clears the fence.
            releaseDeferredCwdFence(session)
          }
          return accepted ? resolvedPtyId : null
        }
        const rejectedSavedStartup = connectResult
          ? applyTerminalLaunchResult(
              session,
              connectResult,
              outputCallbacks.launchContext,
              'creator'
            )
          : false
        const coldRestore = rejectedSavedStartup ? null : coldRestoreOverride
        if (
          connectResult?.agentResumeRefused === 'unverifiable' &&
          !activeStartup?.resumeSource?.record
        ) {
          session.keepUnrunResumeHandle(startupOverride)
        }
        if (!resolvedPtyId) {
          cleanupUnbound()
          return null
        }
        if (connectResult?.startupCwdFallback?.kind === 'worktree') {
          writeTerminalOutput(session.pane.terminal, STARTUP_CWD_FALLBACK_NOTICE, {
            foreground: shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
          })
        }
        if (connectResult?.agentResumeUnavailable) {
          // Dropped resume argv starts a new session; do not claim the previous session was restored.
          options.onAgentResumeUnavailable?.()
        } else if (coldRestore?.hasSleepingRecord) {
          session.showSessionRestoredBanner()
        }
        session.keepResumeRecordAfterColdRestoreSpawn(coldRestore)
        if (
          connectResult &&
          session.activePanePtyBinding !== resolvedPtyId &&
          session.transport.getPtyId() === resolvedPtyId
        ) {
          // Daemon adoption can turn fresh spawn into reattach, which skips onPtySpawn to preserve recency.
          session.bindActivePanePty(resolvedPtyId, {
            updateTabPtyId: 'if-missing',
            sampleVisibleForegroundAgent: true
          })
        }
        codexRestart.notifyKeptOldAccount(
          resolvedPtyId,
          connectResult?.codexRestartKeptOldAccount === true,
          activeStartup,
          session.transportOptions
        )
        session.reconcilePtySizeAfterSpawn(resolvedPtyId, cols, rows)
        const gen = await preSignalPromise
        // Bound PTYs own their serializer even after rejected declaration; generation only settles pending declaration state.
        if (!isRemoteRuntimePtyId(resolvedPtyId) || !hasPtySerializer(resolvedPtyId)) {
          session.registerPaneSerializerFor(resolvedPtyId)
        }
        if (typeof gen === 'number') {
          void window.api.pty.settlePaneSerializer(session.cacheKey, gen).catch(() => {})
        }
        session.finishReattachLiveDataDeferral(true, outputCallbacks.generation)
        return resolvedPtyId
      })
      .catch(async (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        if (claimedReplacedPtyId && codexRestart.isWindowsCodexRestartKeptRunning(message)) {
          paneClosed = true
          return restoreKept(claimedReplacedPtyId)
        }
        const refused =
          isPaneOwnerRefusal(message) ||
          isClosedPaneRefusal(message) ||
          codexRestart.readWindowsCodexRestartRefusal(message) !== null
        if (!ownerRefused && refused) {
          outputCallbacks.callbacks.onError(message)
        }
        cleanupUnbound()
        return null
      })
      .finally(() => {
        if (pendingSpawnByPaneKey.get(session.pendingSpawnKey) === trackedPromise) {
          pendingSpawnByPaneKey.delete(session.pendingSpawnKey)
          pendingSpawnGenerationByPaneKey.delete(session.pendingSpawnKey)
        }
      })
    void trackedPromise.then((spawnedPtyId) => {
      if (spawnedPtyId) {
        // Fresh-spawn recovery has no reattach settle point; report binding here so healed attempts cannot remain pending and block later recovery.
        session.settlePaneAttachAttempt?.('success')
        return
      }
      queueMicrotask(() => {
        if (session.disposed || outputCallbacks.generation !== session.transportStreamGeneration) {
          return
        }
        if (session.transport.getPtyId() || pendingSpawnByPaneKey.has(session.pendingSpawnKey)) {
          return
        }
        settleSpawnThatLeftPaneUnbound(session, { ownerRefused, paneClosed }, () => {
          const retry = () =>
            session.startFreshSpawn(startupOverride, options).then((ptyId) => ptyId !== null)
          armPaneOwnerRetry(session, outputCallbacks.generation, retry, startupOverride)
        })
      })
    })
    // Key concurrent spawns by tab and pane so a remount cannot adopt its sibling’s PTY.
    pendingSpawnByPaneKey.set(session.pendingSpawnKey, trackedPromise)
    pendingSpawnGenerationByPaneKey.set(session.pendingSpawnKey, session.tabGeneration)
    return trackedPromise
  }
  session.startFreshSpawn = (...args: Parameters<typeof startFreshSpawn>) =>
    runPaneResumeAttempt(session, () => startFreshSpawn(...args))
}
