import {
  coldRestorePayloadFromInfo,
  coldRestoreWithShellPosition
} from '../../history/restoration/cold-restore-payload-cache'
import { isAgentSessionClaimedSpawnResult } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  daemonReattachSnapshotFields,
  daemonSpawnResultIdentity
} from './daemon-spawn-result-identity'
import { retireUnexpectedAttachOnlySpawn } from './daemon-attach-only-retirement'
import type { DaemonPtyColdRestores } from './daemon-pty-cold-restores'
import type { DaemonPtyDaemonRecovery } from './daemon-pty-daemon-recovery'
import type { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'
import type { DaemonPtyPendingSpawns } from './daemon-pty-pending-spawns'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { DaemonPtySpawnContext, DaemonPtySpawnRequest } from './daemon-pty-spawn-request'
import { providerSequenceFromCreateOrAttach } from './daemon-pty-provider-sequence'
import type { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { takeHistoryRecoveryFreeze } from '../checkpointing/daemon-history-recovery-freeze'
import type { DaemonPtyBufferSnapshots } from '../checkpointing/daemon-pty-buffer-snapshots'
import {
  getRecoveredHistorySeedSegments,
  isMemoryHistorySeeded,
  markMemorySeededForCheckpoint,
  sleptScreenSeedSegments
} from '../../history/seed-transfer/terminal-history-seed-segments'
import type { HistoryManager } from '../../history/storage/history-manager'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

type SpawnResultParts = {
  client: Pick<DaemonClient, 'request'>
  historyManager: HistoryManager | null
  sessions: DaemonPtySessions
  needs: CheckpointNeeds
  focusTracker: Pick<DaemonPtyFocusTracker, 'forget'>
  recovery: Pick<DaemonPtyDaemonRecovery, 'clearSessionAwaitingRecovery'>
  coldRestores: Pick<
    DaemonPtyColdRestores,
    'keep' | 'recoverForSpawn' | 'saveOnDamagedFiles' | 'saveRunningShell' | 'sleptScreen'
  >
  pendingSpawns: Pick<DaemonPtyPendingSpawns, 'resultForExitBeforeSpawnReply'>
  requests: Pick<DaemonPtySpawnRequest, 'createOrAttachSpawn'>
  snapshots: Pick<DaemonPtyBufferSnapshots, 'overlayDurableRestoreSnapshot'>
  markSessionDirty: (sessionId: string) => void
}

/** Turns the daemon's reply into a session this adapter holds, restored from history where needed. */
export class DaemonPtySpawnResult {
  constructor(private readonly parts: SpawnResultParts) {}

  async finishSpawn(
    context: DaemonPtySpawnContext,
    initialResult: CreateOrAttachResult
  ): Promise<PtySpawnResult> {
    const { client, historyManager, sessions, needs, recovery, pendingSpawns, coldRestores } =
      this.parts
    const {
      opts,
      operation,
      historyRecovery,
      requestedSessionId,
      attachOnly,
      restoreSkippedForLiveSession
    } = context
    let { sessionId, wslDistro, restoreInfo, effectiveCwd, effectiveCols, effectiveRows } = context
    const createOrAttach = async (historySeedSegments: readonly string[] | null) => {
      Object.assign(context, {
        sessionId,
        restoreInfo,
        historySeedSegments,
        effectiveCwd,
        effectiveCols,
        effectiveRows
      })
      const created = await this.parts.requests.createOrAttachSpawn(context, historySeedSegments)
      // Why: a spawn whose restored folder was gone retried in the asked one; keep that, not the gone one.
      ;({ effectiveCwd, restoreInfo } = context)
      return created
    }
    let result = initialResult
    const finalizeSpawnResult = (spawnResult: PtySpawnResult): PtySpawnResult =>
      pendingSpawns.resultForExitBeforeSpawnReply(sessionId, result, operation) ?? {
        ...spawnResult,
        ...(!result.isNew ? { isReattach: true } : {}),
        ...(result.hostTerminalUsage ? { hostTerminalUsage: result.hostTerminalUsage } : {}),
        ...(result.releaseUsersRecorded ? { releaseUsersRecorded: true as const } : {}),
        ...(result.isNew && !historyRecovery.identityChanged
          ? { startupCwdSource: effectiveCwd === opts.cwd ? 'request' : 'recovered-history' }
          : {})
      }
    let historySeedSegments = restoreInfo ? getRecoveredHistorySeedSegments(restoreInfo) : null
    const adoptSpawnResultSession = async (spawnResult: CreateOrAttachResult): Promise<void> => {
      const requestedSessionId = sessionId
      if (
        opts.agentSessionEnsure &&
        !isAgentSessionClaimedSpawnResult(spawnResult.agentSessionEnsure)
      ) {
        // A malformed claimed response may follow a spawn; retire only the requested session before rejecting.
        this.parts.focusTracker.forget(requestedSessionId)
        await client.request('kill', { sessionId: requestedSessionId }).catch(() => {})
        throw new Error('agent_session_claim_unavailable')
      }
      sessionId = spawnResult.agentSessionEnsure?.owner.ptyId ?? requestedSessionId
      context.sessionId = sessionId
      if (requestedSessionId === sessionId) {
        return
      }
      if (historyRecovery.freeze) {
        historyManager?.abandonRecoveryFreeze(historyRecovery.freeze)
        historyRecovery.freeze = null
      }
      historyRecovery.unreadableSessionId = null
      historyRecovery.identityChanged = true
      restoreInfo = null
      historySeedSegments = null
    }
    if (attachOnly && result.isNew) {
      operation.ignoreNextExit = true
      this.parts.focusTracker.forget(requestedSessionId)
      await retireUnexpectedAttachOnlySpawn(requestedSessionId, () =>
        client.request('kill', { sessionId: requestedSessionId, immediate: true })
      )
      throw new SessionNotFoundError(requestedSessionId)
    }
    await adoptSpawnResultSession(result)
    // Both ids: adoptSpawnResultSession may have rewritten sessionId to the claim owner.
    recovery.clearSessionAwaitingRecovery(requestedSessionId)
    recovery.clearSessionAwaitingRecovery(sessionId)
    let providerWslDistro = result.wslDistro
    const publishSpawnReply = (): PtySpawnResult | null => {
      sessions.inventory.spawned(sessionId, result.incarnationId, result.wslDistro)
      const exited = pendingSpawns.resultForExitBeforeSpawnReply(sessionId, result, operation)
      if (exited) {
        return exited
      }
      sessions.noteSpawnReply(sessionId, result)
      // Null overrides caller WSL preference; undefined preserves compatibility with older daemons.
      providerWslDistro = result.wslDistro === undefined ? wslDistro : result.wslDistro
      wslDistro = providerWslDistro ?? undefined
      context.wslDistro = wslDistro
      sessions.noteWslDistro(
        sessionId,
        wslDistro,
        providerWslDistro === null || result.isNew,
        result.incarnationId
      )
      return null
    }
    const exitedResult = publishSpawnReply()
    if (exitedResult) {
      return exitedResult
    }
    if (wslDistro && opts.env?.ORCA_PANE_KEY) {
      sessions.wslPaneKeys.set(sessionId, opts.env.ORCA_PANE_KEY)
    }

    if (effectiveCwd) {
      sessions.initialCwds.set(sessionId, effectiveCwd)
    }

    // Recheck recovery after probe-to-create races; a raced clean-exit marker must not discard the checkpoint.
    // Before a wake is resolved: that queues a full save, which needs the old rows in the shell.
    if (!historyRecovery.identityChanged && result.isNew && restoreSkippedForLiveSession) {
      restoreInfo = await context.detectColdRestore({ ignoreCleanEnd: true })
      const sleptScreen =
        historyRecovery.unreadableSessionId === sessionId
          ? coldRestores.sleptScreen(sessionId)
          : undefined
      const size = sleptScreen ?? restoreInfo
      historySeedSegments = sleptScreen
        ? sleptScreenSeedSegments(sleptScreen.scrollback, sleptScreen.rows)
        : restoreInfo && getRecoveredHistorySeedSegments(restoreInfo)
      if (size && historySeedSegments && historySeedSegments.length > 0) {
        // Replace the unseeded race winner with a restored PTY before publishing it.
        if (result.incarnationId) {
          operation.ignoredExitIncarnationIds.add(result.incarnationId)
        }
        operation.ignoreNextExit = true
        await client.request('kill', { sessionId, immediate: true })
        effectiveCwd = restoreInfo?.cwd ?? effectiveCwd
        effectiveCols = size.cols
        effectiveRows = size.rows
        result = await createOrAttach(historySeedSegments)
        await adoptSpawnResultSession(result)
        const exitedRetryResult = publishSpawnReply()
        if (exitedRetryResult) {
          return exitedRetryResult
        }
        if (effectiveCwd) {
          sessions.initialCwds.set(sessionId, effectiveCwd)
        }
      }
    }

    const pid = typeof result.pid === 'number' && result.pid > 0 ? result.pid : null

    // StrictMode can spawn twice; cached cold restore must survive the second, non-new result.
    const cachedRestore = coldRestores.recoverForSpawn(sessionId, result, historyRecovery, {
      cwd: effectiveCwd ?? '',
      cols: effectiveCols,
      rows: effectiveRows
    })
    const recordRestoredStart = (): void => {
      if (result.isNew && effectiveCwd && !historyRecovery.identityChanged) {
        historyManager?.recordRestoredStart(sessionId, effectiveCwd)
      }
    }
    if (result.isNew) {
      needs.otherShellFiles.add(sessionId)
    }
    if (cachedRestore?.kind === 'cold') {
      recordRestoredStart()
      return finalizeSpawnResult({
        id: sessionId,
        ...daemonSpawnResultIdentity(result),
        pid,
        coldRestore: cachedRestore.payload,
        ...(providerWslDistro !== undefined ? { wslDistro: providerWslDistro } : {})
      })
    }
    if (cachedRestore?.kind === 'live') {
      restoreInfo = null
    }

    if (
      !cachedRestore &&
      !historyRecovery.identityChanged &&
      !result.isNew &&
      result.historySeeded === false
    ) {
      restoreInfo = await context.detectColdRestore()
      historySeedSegments = restoreInfo ? getRecoveredHistorySeedSegments(restoreInfo) : null
    }

    // Without a writer (files locked at an earlier attach) output may be missing from the files.
    const wasAlreadyManaged =
      sessions.active.has(sessionId) && historyManager?.hasWriter(sessionId) !== false
    sessions.active.add(sessionId)
    const providerSequence = providerSequenceFromCreateOrAttach(result)

    if (restoreInfo && (result.isNew || result.historySeeded === false)) {
      const recovered = coldRestorePayloadFromInfo(restoreInfo)
      const coldRestore =
        recovered && coldRestoreWithShellPosition(recovered, result.historySeedShellPosition)
      const canReanchorHistory =
        !historySeedSegments || historySeedSegments.length === 0 || result.historySeeded === true
      // Preserve existing recovery bytes until the revived generation can safely re-anchor history.
      if (historyManager && !historyRecovery.identityChanged) {
        const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
        const size = { cwd: effectiveCwd ?? '', cols: effectiveCols, rows: effectiveRows }
        if (
          coldRestore &&
          coldRestores.saveOnDamagedFiles(
            sessionId,
            result,
            historyRecovery,
            recoveryFreeze,
            coldRestore,
            size
          )
        ) {
          // Its first full save replaces the damaged files.
        } else if (historyRecovery.unreadableSessionId === sessionId) {
          await historyManager.openSession(sessionId, {
            ...size,
            ...(recoveryFreeze ? { recoveryFreeze } : {}),
            quarantineUnreadableRecovery: true
          })
          if (historyManager.hasWriter(sessionId)) {
            needs.full.add(sessionId)
            needs.live.add(sessionId)
            needs.lastFullAt.delete(sessionId)
          }
        } else if (canReanchorHistory) {
          historyManager.registerWriter(sessionId, recoveryFreeze)
          needs.full.add(sessionId)
          // The new generation has no checkpoint; discard any cooldown inherited from before the crash.
          needs.lastFullAt.delete(sessionId)
        } else {
          // Keep old recovery files if the daemon cannot include them; a fresh-only checkpoint would erase them.
          historyManager.suspendSession(sessionId, recoveryFreeze)
        }
      }
      recordRestoredStart()
      if (coldRestore) {
        coldRestores.keep(sessionId, coldRestore)
      }
      return finalizeSpawnResult({
        id: sessionId,
        ...daemonSpawnResultIdentity(result),
        pid,
        ...(coldRestore ? { coldRestore } : {}),
        ...(providerWslDistro !== undefined ? { wslDistro: providerWslDistro } : {}),
        ...(providerSequence ? { providerSequence } : {})
      })
    }

    const seededFromMemory = isMemoryHistorySeeded(restoreInfo, context, result)
    if (historyManager && !historyRecovery.identityChanged && result.isNew) {
      const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
      await historyManager.openSession(sessionId, {
        cwd: effectiveCwd ?? '',
        cols: effectiveCols,
        rows: effectiveRows,
        ...(recoveryFreeze ? { recoveryFreeze } : {}),
        ...(historyRecovery.unreadableSessionId === sessionId
          ? { quarantineUnreadableRecovery: true }
          : {})
      })
      needs.otherShellFiles.delete(sessionId)
      if (!seededFromMemory) {
        needs.savedRows.set(sessionId, 0)
      } else {
        needs.savedRows.delete(sessionId)
        markMemorySeededForCheckpoint(sessionId, needs.full, needs.lastFullAt, (id) =>
          this.parts.markSessionDirty(id)
        )
      }
    } else if (
      historyManager &&
      !historyRecovery.identityChanged &&
      (result.historySeeded === false || historyRecovery.unreadableSessionId === sessionId)
    ) {
      coldRestores.saveRunningShell(
        sessionId,
        result,
        historyRecovery,
        context.runningShellHistory,
        {
          cwd: effectiveCwd,
          cols: effectiveCols,
          rows: effectiveRows
        }
      )
    } else if (historyManager && !historyRecovery.identityChanged) {
      // Register a writer without deleting the still-authoritative checkpoint on warm reattach.
      historyManager.registerWriter(
        sessionId,
        takeHistoryRecoveryFreeze(historyRecovery, sessionId)
      )
      if (!wasAlreadyManaged) {
        // Prior adapters may have drained unpersisted records; prove continuity on the first compaction.
        needs.full.add(sessionId)
        needs.continuity.add(sessionId)
        if (result.historySeeded === true) {
          needs.seeded.add(sessionId)
        }
        needs.lastFullAt.delete(sessionId)
      }
    }

    if (result.isNew || !result.snapshot) {
      return finalizeSpawnResult({
        ...(result.appliedCell ? { appliedCell: result.appliedCell } : {}),
        id: sessionId,
        ...daemonSpawnResultIdentity(result),
        pid,
        ...(providerWslDistro !== undefined ? { wslDistro: providerWslDistro } : {}),
        ...(providerSequence ? { providerSequence } : {}),
        ...(seededFromMemory ? { historySeeded: true as const } : {})
      })
    }

    const reattachSnapshot = await this.parts.snapshots.overlayDurableRestoreSnapshot(
      sessionId,
      result.snapshot
    )
    return finalizeSpawnResult({
      id: sessionId,
      ...daemonSpawnResultIdentity(result),
      pid,
      ...(providerWslDistro !== undefined ? { wslDistro: providerWslDistro } : {}),
      ...daemonReattachSnapshotFields(reattachSnapshot, providerSequence)
    })
  }
}
