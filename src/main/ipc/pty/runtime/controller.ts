import { isHostShuttingDown, onHostShutdown } from '../../../host/host-shutdown-state'
import { LocalPtyHostShuttingDownError } from '../provider/local-startup-promises'
import { adoptMaterializedRuntimePtySpawn } from './spawn-early'
import { createRuntimePtySpawnState } from './spawn-state'
import {
  getLocalPtyProvider,
  getProviderForPty,
  hasPtyProviderForInspection
} from '../../../providers/pty/registry'
import {
  getLocalAutomaticWorkStatus,
  localTerminalLimit,
  resumeLocalAutomaticWork
} from '../../../daemon/providers/lifecycle/daemon-automatic-work-resume'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  armRuntimeCodexAccountRestart,
  prepareWindowsCodexAccountRestart
} from '../../../pty/host-env/codex-restart-runtime'
import { claimRuntimePaneCreate, makePaneSpawnReservationKey } from '../pane/spawn-reservation'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { requestRepaintFromRuntimeController } from './pty-repaint-request'
import { spawnPtyFromRuntimeController } from './spawn'
import {
  killPtyFromRuntimeController,
  retireRejectedPtyFromRuntimeController,
  stopAndWaitPtyFromRuntimeController
} from './kill'
import {
  attachPtyFromRuntimeController,
  clearBufferFromRuntimeController,
  resetInputModesFromRuntimeController,
  confirmForegroundProcessFromRuntimeController,
  confirmShellForegroundFromRuntimeController,
  getCwdFromRuntimeController,
  getForegroundProcessFromRuntimeController,
  getRendererSerializerGenerationFromRuntimeController,
  getSizeFromRuntimeController,
  hasChildProcessesFromRuntimeController,
  hasPtyFromRuntimeController,
  getPtyAvailabilityFromRuntimeController,
  hasRendererSerializerFromRuntimeController,
  supportsForegroundObservationFromRuntimeController,
  inspectProcessFromRuntimeController,
  probePtyLivenessFromRuntimeController,
  resizePtyFromRuntimeController,
  waitForRendererSerializerFromRuntimeController,
  writePtyFromRuntimeController
} from './operations'
import {
  canProvideAuthoritativeBufferSnapshotFromRuntimeController,
  serializeProviderBufferFromRuntimeController,
  supportsVisibleProjectionSnapshotFromRuntimeController
} from './provider-buffer-snapshot'
import { supportsForegroundProcessEvidenceFromRuntimeController } from './foreground-process-evidence-capability'
import {
  listLocalProcessesForExitProofFromRuntimeController,
  listProcessesFromRuntimeController,
  listProcessesWithHostScopeFromRuntimeController
} from './inventory-operations'
import { rendererSerializerReadiness } from '../pane/serializer-state'
import { observeInProcessWorkerExits } from './in-process-exit-observer'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { keepsAbsentBindingForSwap } from '../spawn/spawn-absent-binding-swap'

export function installPtyRuntimeController(deps: PtyRuntimeControllerDeps): void {
  const { runtime, adoptStablePane, requestSerializedBuffer } = deps

  observeInProcessWorkerExits(runtime?.parts.ptyHost)
  // As pty:spawn does: a local start waits out startup and any daemon restart, so it reaches the new daemon.
  const awaitLocalPtyStartup = async (connectionId: string | null | undefined): Promise<void> => {
    await deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(connectionId))
  }
  runtime?.parts.ptyHost.setPtyController({
    claimStablePaneCreate: (args) => {
      const paneKey = makePaneKey(args.tabId, args.leafId)
      const ownerKey = makePaneSpawnReservationKey(args.worktreeId, args.connectionId, paneKey)
      return ownerKey ? claimRuntimePaneCreate(ownerKey) : () => {}
    },
    prepareCodexAccountRestart: async (args) => {
      const isSharing = () => deps.getSettings?.()?.codexShareHistoryAcrossAccounts !== false
      const prepared = await prepareWindowsCodexAccountRestart({
        ...args,
        shareHistoryAcrossAccounts: isSharing(),
        prepareCodexResumeHome: deps.prepareCodexResumeHome
      })
      const keptOldAccount = prepared?.keptOldAccount === true || !isSharing()
      const release = !keptOldAccount
        ? armRuntimeCodexAccountRestart(args.paneKey, {
            resumeOnSelectedAccount: true,
            ...(prepared ? { prepared: prepared.prepared } : {})
          })
        : prepared?.keptOldAccount
          ? armRuntimeCodexAccountRestart(args.paneKey, {
              resumeOnSelectedAccount: false,
              prepared: prepared.prepared
            })
          : () => {}
      const transcriptPath =
        !keptOldAccount || prepared?.keptOldAccount ? prepared?.transcriptPath : undefined
      return {
        release,
        ...(transcriptPath ? { transcriptPath } : {}),
        ...(keptOldAccount ? { keptOldAccount: true } : {})
      }
    },
    adoptStablePane: async (args) => {
      if (args.signal?.aborted) {
        throw new Error('client_disconnected')
      }
      await awaitLocalPtyStartup(args.connectionId)

      const adopted = await adoptStablePane({
        ...args,
        // Only a fresh launch can swap the dead binding.
        keepAbsentBinding: args.spawnFresh !== undefined && keepsAbsentBindingForSwap({ args })
      })
      if (adopted) {
        await adoptMaterializedRuntimePtySpawn(
          createRuntimePtySpawnState(deps, { ...args, adoptedStablePane: adopted })
        )
      }
      return adopted
    },
    spawn: async (args) => {
      await awaitLocalPtyStartup(args.connectionId)
      return spawnPtyFromRuntimeController(deps, args)
    },
    // Local owner only: read-only status stays passive on deferred idle boots; edits/resume acquire live authority.
    terminalLimit: async (update) => {
      if (update === undefined) {
        await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
        return localTerminalLimit(getLocalPtyProvider(), undefined)
      }
      await awaitLocalPtyStartup(null)
      return localTerminalLimit(getLocalPtyProvider(), update)
    },
    getAutomaticWorkStatus: async () => {
      await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
      return getLocalAutomaticWorkStatus(getLocalPtyProvider())
    },
    resumeAutomaticWork: async (preview) => {
      await awaitLocalPtyStartup(null)
      return resumeLocalAutomaticWork(getLocalPtyProvider(), preview)
    },
    write: (ptyId, data, inputKind) => writePtyFromRuntimeController(deps, ptyId, data, inputKind),
    writeWithSettlement: (ptyId, data, inputKind, policy) =>
      writePtyFromRuntimeController(deps, ptyId, data, inputKind, {
        waitForSettlement: true,
        policy
      }),
    probePtyLiveness: (ptyId) => probePtyLivenessFromRuntimeController(deps, ptyId),
    // Attach-only ingestion serves unmounted daemon sessions without creating/resizing; SSH uses leases and local PTYs already stream.
    attach: (ptyId) => attachPtyFromRuntimeController(deps, ptyId),
    kill: (ptyId) => killPtyFromRuntimeController(deps, ptyId),
    retireRejectedPty: (ptyId, stopConfirmed, incarnationId) =>
      retireRejectedPtyFromRuntimeController(deps, ptyId, stopConfirmed, incarnationId),
    stopAndWait: (ptyId, opts) => stopAndWaitPtyFromRuntimeController(deps, ptyId, opts),
    getForegroundProcess: (ptyId) => getForegroundProcessFromRuntimeController(ptyId),
    supportsForegroundObservation: (ptyId) =>
      supportsForegroundObservationFromRuntimeController(ptyId),
    inspectProcess: (ptyId, options) => inspectProcessFromRuntimeController(ptyId, options),
    confirmForegroundProcess: (ptyId) => confirmForegroundProcessFromRuntimeController(ptyId),
    confirmShellForeground: (ptyId) => confirmShellForegroundFromRuntimeController(ptyId),
    // Why local only: the daemon that outlives main is this host's.
    setLaunchNote: (ptyId, change) => {
      if (hasPtyProviderForInspection(ptyId)) {
        getProviderForPty(ptyId).setLaunchNote?.(ptyId, change)
      }
    },
    getCwd: (ptyId) => getCwdFromRuntimeController(ptyId),
    hasChildProcesses: (ptyId) => hasChildProcessesFromRuntimeController(ptyId),
    clearBuffer: (ptyId) => clearBufferFromRuntimeController(deps, ptyId),
    resetInputModes: (ptyId) => resetInputModesFromRuntimeController(deps, ptyId),
    reportFocusLost: async (ptyId) => {
      try {
        await getProviderForPty(ptyId).reportFocusLost?.(ptyId)
      } catch {
        /* best effort: an older daemon rejects the request */
      }
    },
    prepareInput: (ptyId) => getProviderForPty(ptyId).prepareInput?.(ptyId),
    hasPty: (ptyId) => hasPtyFromRuntimeController(deps, ptyId),
    getPtyAvailability: (ptyId) => getPtyAvailabilityFromRuntimeController(deps, ptyId),
    awaitLocalPtyProviderStartup: async () => {
      const startup = deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
      if (startup) {
        // Quit drains deletions before the final save, so it must also release their startup wait.
        const shutdown = Promise.withResolvers<void>()
        const unsubscribe = onHostShutdown(shutdown.resolve)
        try {
          await Promise.race([startup, shutdown.promise])
        } finally {
          unsubscribe()
        }
      }
      if (isHostShuttingDown()) {
        throw new LocalPtyHostShuttingDownError()
      }
    },
    listProcesses: (hostId, opts) => listProcessesFromRuntimeController(deps, hostId, opts),
    listLocalProcessesForExitProof: () => listLocalProcessesForExitProofFromRuntimeController(deps),
    listProcessesWithHostScope: (opts) =>
      listProcessesWithHostScopeFromRuntimeController(deps, opts),
    supportsForegroundProcessEvidence: (hostId) =>
      supportsForegroundProcessEvidenceFromRuntimeController(hostId),
    serializeBuffer: (ptyId, opts) => {
      // Mobile needs exact screen state and geometry before rendering live TUI output.
      return requestSerializedBuffer(ptyId, opts)
    },
    serializeProviderBuffer: serializeProviderBufferFromRuntimeController,
    supportsVisibleProjectionSnapshot: supportsVisibleProjectionSnapshotFromRuntimeController,
    canProvideAuthoritativeBufferSnapshot:
      canProvideAuthoritativeBufferSnapshotFromRuntimeController,
    hasRendererSerializer: (ptyId) => hasRendererSerializerFromRuntimeController(ptyId),
    getRendererSerializerGeneration: (ptyId) =>
      getRendererSerializerGenerationFromRuntimeController(ptyId),
    waitForRendererSerializer: (ptyId, afterGeneration, timeoutMs, signal) =>
      waitForRendererSerializerFromRuntimeController(ptyId, afterGeneration, timeoutMs, signal),
    forgetRendererSerializer: (ptyId) => rendererSerializerReadiness.clear(ptyId),
    getSize: (ptyId) => getSizeFromRuntimeController(ptyId),
    resize: (ptyId, cols, rows) => resizePtyFromRuntimeController(deps, ptyId, cols, rows),
    requestRepaint: (ptyId) => requestRepaintFromRuntimeController(deps, ptyId)
  })
}
