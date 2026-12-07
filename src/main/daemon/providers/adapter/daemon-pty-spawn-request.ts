import { daemonConnectionOrdinal } from './daemon-connection-ordinal'
import type { CreateOrAttachReply } from './daemon-pty-provider-sequence'
import { takeHistoryRecoveryFreeze } from '../checkpointing/daemon-history-recovery-freeze'
import type { SpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
  bindDaemonWorkerLifecycle,
  retireExhaustedWorkerLifecycleDaemon
} from './daemon-worker-lifecycle-binding'
import type { ColdRestorePayload } from '../../history/restoration/cold-restore-payload-cache'
import type { DaemonAuditObservation } from '../../observability/daemon-audit-classifier'
import {
  DaemonPtyRuntimeState,
  type HistoryRecoveryContext,
  type PendingDaemonSpawnOperation,
  type SnapshotCheckpointResult
} from './daemon-pty-runtime-state'
import { isDaemonGoneError } from '../../endpoint/identity/daemon-endpoint-errors'
import { HISTORY_SEED_TRANSFER_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { NdjsonLineTooLongError } from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  iterateTerminalHistorySeedChunks,
  measureTerminalHistorySeed,
  TERMINAL_HISTORY_INLINE_SEED_CODE_UNITS
} from '../../history/seed-transfer/terminal-history-seed-chunks'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { GetSnapshotResult } from '../../protocol/daemon-rpc-contract'
import type { DaemonPtySpawnContext } from './daemon-pty-spawn-context'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { resolveSafePtyDefaultCwd } from '../../../providers/working-directory/default-cwd'
import { isMissingWorkingDirectoryError } from '../../../providers/working-directory/validation'
import { resolveWindowsHostShellRequestAsync } from '../../../pty/shell-startup/windows-host-shell-request'

/** A daemon kept running across an update trusts `interactive` even for a claimed resume. */
function forwardedSpawnIntent(intent: SpawnIntent, claim: unknown): SpawnIntent {
  return intent === 'interactive' && claim !== undefined ? 'automatic-restore' : intent
}

export type { DaemonPtySpawnContext } from './daemon-pty-spawn-context'

export abstract class DaemonPtySpawnRequest extends DaemonPtyRuntimeState {
  protected abstract takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
    }
  ): Promise<SnapshotCheckpointResult>
  protected abstract markSessionDirty(sessionId: string): void
  protected abstract writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<'done' | 'deferred'>
  protected abstract releasePendingRespawnAdoptionLease(): void
  protected abstract setupEventRouting(): void
  protected abstract scheduleCheckpointTimer(): void
  protected abstract stopCheckpointTimer(): void
  protected abstract recordAuthenticatedIdentity(): void
  protected abstract runExclusiveCheckpoint(
    operation: () => Promise<void>,
    options?: { rescheduleDirty?: boolean; callerDeadlineMs?: number }
  ): Promise<boolean>
  protected abstract checkpointAllSessions(): Promise<void>
  protected abstract ensureConnected(deadlineMs?: number): Promise<void>
  protected abstract withHistorySpawnLock<T>(
    sessionId: string,
    operation: () => Promise<T>
  ): Promise<T>
  protected abstract reconnectAfterWriteFailure(): void
  protected abstract checkpointSessions(
    sessionIds: Iterable<string>,
    opts?: { final?: boolean; teardown?: boolean }
  ): Promise<Set<string>>
  protected abstract publishAuditObservation(observation: DaemonAuditObservation): void
  protected abstract isRetiredEndpointTokenMissing(): boolean
  protected abstract withDaemonRetry<T>(fn: () => Promise<T>): Promise<T>
  protected abstract replaceUnhealthyMacResolverDaemonBeforeNewPty(): Promise<void>
  protected abstract replaceStaleBundleDaemonBeforeNewPty(): Promise<void>
  protected abstract replaceSeveredMacTccDaemonBeforeNewPty(): Promise<void>
  abstract setPtyBackgrounded(id: string, background: boolean): void
  abstract getAppliedSize(id: string): Promise<{ cols: number; rows: number } | null>
  protected abstract resultForExitBeforeSpawnReply(
    sessionId: string,
    result: CreateOrAttachResult,
    operation: PendingDaemonSpawnOperation
  ): PtySpawnResult | null
  protected abstract buildColdRestorePayload(
    restoreInfo: ColdRestoreInfo
  ): ColdRestorePayload | null
  protected abstract overlayDurableRestoreSnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<GetSnapshotResult['snapshot']>,
    scrollbackRows?: number
  ): Promise<NonNullable<GetSnapshotResult['snapshot']>>

  protected recoverCachedColdRestore(
    sessionId: string,
    result: CreateOrAttachResult,
    historyRecovery: HistoryRecoveryContext
  ) {
    const cached = this.coldRestoreCache.resolveSpawn(
      sessionId,
      result,
      this.sleepRestoreSessionIds.delete(sessionId)
    )
    if (!cached) {
      return null
    }
    this.activeSessionIds.add(sessionId)
    if (this.historyManager && !historyRecovery.identityChanged) {
      const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
      if (historyRecovery.unreadableSessionId === sessionId) {
        this.historyManager.suspendSession(sessionId, recoveryFreeze)
      } else {
        this.historyManager.reopenSession(sessionId, recoveryFreeze)
        if (result.isNew) {
          // Commit the replacement's full screen before appending incremental output.
          this.sessionsNeedingFullCheckpoint.add(sessionId)
          this.lastFullCheckpointAt.delete(sessionId)
        }
      }
    }
    return cached
  }

  protected async createOrAttachSpawn(
    context: DaemonPtySpawnContext,
    historySeedSegments: readonly string[] | null
  ): Promise<CreateOrAttachResult> {
    const shellRequest = context.attachOnly
      ? undefined
      : await resolveWindowsHostShellRequestAsync({
          shellOverride: context.opts.shellOverride,
          terminalWindowsPowerShellImplementation:
            context.opts.terminalWindowsPowerShellImplementation,
          env: context.opts.env
        })
    const launch = context.opts.workerLifecycle
    if (
      launch &&
      (context.attachOnly ||
        context.restoreInfo ||
        historySeedSegments?.length ||
        context.opts.isNewSession !== true ||
        !context.shellReadySupported ||
        context.opts.agentSessionEnsure)
    ) {
      launch.onClosed()
      throw new Error('worker_lifecycle_requires_fresh_session')
    }
    const lifecycle = launch
      ? bindDaemonWorkerLifecycle(this.client, context.sessionId, launch, context.opts.signal)
      : undefined
    const lifecycleDaemon = lifecycle ? this.client.getDaemonIdentity() : null
    const requestCreateOrAttach = async (
      historySeed: string | undefined,
      historySeedTransferId: string | undefined
    ): Promise<CreateOrAttachReply> => {
      const { opts } = context
      if (opts.signal?.aborted) {
        throw new Error('client_disconnected')
      }
      const payload = {
        sessionId: context.sessionId,
        cols: context.effectiveCols,
        rows: context.effectiveRows,
        cwd: context.effectiveCwd,
        env: opts.env,
        envToDelete: opts.envToDelete,
        command: context.attachOnly ? undefined : opts.command,
        ...(lifecycle ? { workerLifecycle: lifecycle.plan } : {}),
        ...(!context.attachOnly && opts.startupNotice ? { startupNotice: opts.startupNotice } : {}),
        startupCommandDelivery: context.attachOnly ? undefined : opts.startupCommandDelivery,
        launchAgent: context.attachOnly ? undefined : opts.launchAgent,
        ...(context.attachOnly && !context.emulateLegacyAttachOnly ? { attachOnly: true } : {}),
        shellOverride: shellRequest?.shellOverride,
        terminalShellArgs: context.attachOnly ? undefined : opts.terminalShellArgs,
        terminalWindowsWslDistro: context.attachOnly
          ? undefined
          : (context.wslDistro ?? opts.terminalWindowsWslDistro),
        terminalWindowsPowerShellImplementation:
          shellRequest?.terminalWindowsPowerShellImplementation,
        shellReadySupported: context.attachOnly ? false : context.shellReadySupported,
        ...(!context.attachOnly && context.shellReadyTimeoutMs !== undefined
          ? { shellReadyTimeoutMs: context.shellReadyTimeoutMs }
          : {}),
        ...(historySeed ? { historySeed } : {}),
        ...(historySeedTransferId ? { historySeedTransferId } : {}),
        ...(process.platform !== 'win32' && (historySeed || historySeedTransferId)
          ? { historySeedAfterContent: true }
          : {}),
        ...(this.supportsStartupIngress && !context.attachOnly && opts.startupIngress
          ? { startupIngress: opts.startupIngress }
          : {}),
        ...(!context.attachOnly && opts.spawnIntent
          ? { spawnIntent: forwardedSpawnIntent(opts.spawnIntent, opts.agentSessionEnsure) }
          : {}),
        ...(!context.attachOnly && opts.agentSessionEnsure
          ? { agentSessionEnsure: opts.agentSessionEnsure }
          : {}),
        ...(!context.attachOnly && opts.useRustPtyHost === true ? { useRustPtyHost: true } : {})
      }
      // A reply settles only on the connection that carried its request.
      const answeringConnection = daemonConnectionOrdinal(this.client)
      const created = await (opts.signal
        ? this.client.request<CreateOrAttachResult>(
            'createOrAttach',
            payload,
            undefined,
            opts.signal
          )
        : this.client.request<CreateOrAttachResult>('createOrAttach', payload))
      return { ...created, answeringConnection }
    }

    let historySeedUnavailable = false
    const deliverSeedAndCreate = async (): Promise<CreateOrAttachResult> => {
      if (!historySeedSegments || historySeedSegments.length === 0) {
        return requestCreateOrAttach(undefined, undefined)
      }
      const metrics = measureTerminalHistorySeed(historySeedSegments)
      if (metrics.codeUnits <= TERMINAL_HISTORY_INLINE_SEED_CODE_UNITS) {
        try {
          return await requestCreateOrAttach(historySeedSegments.join(''), undefined)
        } catch (error) {
          if (!(error instanceof NdjsonLineTooLongError)) {
            throw error
          }
          historySeedUnavailable = true
          return requestCreateOrAttach(undefined, undefined)
        }
      }
      if (this.protocolVersion < HISTORY_SEED_TRANSFER_PROTOCOL_VERSION) {
        historySeedUnavailable = true
        return requestCreateOrAttach(undefined, undefined)
      }

      let transferId: string | undefined
      try {
        const started = await this.client.request<{ transferId: string }>(
          'startHistorySeedTransfer',
          metrics
        )
        transferId = started.transferId
        let index = 0
        for (const data of iterateTerminalHistorySeedChunks(historySeedSegments)) {
          await this.client.request('appendHistorySeedTransfer', { transferId, index, data })
          index += 1
        }
        await this.client.request('finishHistorySeedTransfer', { transferId })
      } catch (error) {
        if (transferId) {
          await this.client.request('abortHistorySeedTransfer', { transferId }).catch(() => {})
        }
        if (isDaemonGoneError(error)) {
          throw error
        }
        historySeedUnavailable = true
        return requestCreateOrAttach(undefined, undefined)
      }
      return requestCreateOrAttach(undefined, transferId)
    }
    const requestedCwd = context.opts.cwd ?? resolveSafePtyDefaultCwd()
    const result = await deliverSeedAndCreate().catch(async (error: unknown) => {
      if (lifecycle) {
        lifecycle.close()
        await retireExhaustedWorkerLifecycleDaemon(this.client, lifecycleDaemon, error)
        throw error
      }
      const recovered = context.restoreInfo
      // Why: the folder a pane slept in can be deleted before it wakes; it then opens where it
      // was asked to, as it did before the folder was kept.
      if (
        !recovered ||
        context.effectiveCwd === requestedCwd ||
        !isMissingWorkingDirectoryError(error)
      ) {
        throw error
      }
      context.effectiveCwd = requestedCwd
      context.restoreInfo = { ...recovered, cwd: requestedCwd }
      return deliverSeedAndCreate()
    })
    if (lifecycle) {
      if (!result.isNew) {
        lifecycle.close()
        throw new Error('worker_lifecycle_requires_fresh_session')
      }
      lifecycle.confirm(result.incarnationId)
    }
    return historySeedUnavailable && result.historySeeded === undefined
      ? { ...result, historySeeded: false }
      : result
  }

  /** Records a spawn result's WSL distro (and its boot id), or clears it when `clear`. */
  protected noteSpawnWslDistro(
    sessionId: string,
    wslDistro: string | undefined,
    clear: boolean,
    incarnationId?: string
  ): void {
    if (wslDistro) {
      this.wslDistrosBySessionId.set(sessionId, wslDistro)
      this.wslBridgeBootIdentity.noteSpawn(sessionId, wslDistro, incarnationId)
    } else if (clear) {
      this.wslDistrosBySessionId.delete(sessionId)
      this.wslBridgeBootIdentity.forget(sessionId)
    }
  }
}
