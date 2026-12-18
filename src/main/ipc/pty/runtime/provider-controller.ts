import type { PtyIpcSession } from '../session'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import {
  getLocalPtyProvider,
  getProviderForPty,
  hasPtyProviderForInspection
} from '../provider/registry'
import {
  getLocalAutomaticWorkStatus,
  localTerminalLimit,
  resumeLocalAutomaticWork
} from '../../../daemon/providers/lifecycle/daemon-automatic-work-resume'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { claimRuntimePaneCreate, makePaneSpawnReservationKey } from '../pane/spawn-reservation'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { requestRepaintFromRuntimeController } from './pty-repaint-request'
import { killPtyFromRuntimeController, stopForReplacement, type PtyRuntimeKillDeps } from './kill'
import type { PtySessionController } from './controller'
import {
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
import { observeInProcessWorkerExits } from './in-process-exit-observer'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

type ProviderDeps = PtyRuntimeKillDeps &
  Pick<PtyIpcSession, 'inputQueue'> &
  Pick<PtyRuntimeControllerDeps, 'getLocalPtyStartupPromise' | 'invalidateHiddenRendererPtyTail'>

// Inventory and synchronous writes must work before a renderer or a terminal exists.
export function installPtyProviderController(
  deps: ProviderDeps,
  session: PtySessionController,
  onActivity?: () => boolean
): RuntimePtyController {
  observeInProcessWorkerExits(deps.runtime)
  const controller: RuntimePtyController = {
    ...session,
    claimStablePaneCreate: (args) => {
      const paneKey = makePaneKey(args.tabId, args.leafId)
      const ownerKey = makePaneSpawnReservationKey(args.worktreeId, args.connectionId, paneKey)
      return ownerKey ? claimRuntimePaneCreate(ownerKey) : () => {}
    },
    // Local owner only: read-only status stays passive on deferred idle boots; edits/resume acquire live authority.
    terminalLimit: async (update) => {
      if (update === undefined) {
        await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
        return localTerminalLimit(getLocalPtyProvider(), undefined)
      }
      await deps.getLocalPtyStartupPromise(LOCAL_EXECUTION_HOST_ID)
      return localTerminalLimit(getLocalPtyProvider(), update)
    },
    getAutomaticWorkStatus: async () => {
      await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
      return getLocalAutomaticWorkStatus(getLocalPtyProvider())
    },
    resumeAutomaticWork: async (preview) => {
      await deps.getLocalPtyStartupPromise(LOCAL_EXECUTION_HOST_ID)
      return resumeLocalAutomaticWork(getLocalPtyProvider(), preview)
    },
    write: (...args) => {
      if (onActivity?.() === false) {
        return false
      }
      return writePtyFromRuntimeController(deps, ...args)
    },
    writeWithSettlement: (ptyId, data, inputKind, canDispatch, afterWait) => {
      return writePtyFromRuntimeController(
        deps,
        ptyId,
        data,
        inputKind,
        {
          waitForSettlement: true,
          canDispatch
        },
        afterWait
      )
    },
    probePtyLiveness: (ptyId) => probePtyLivenessFromRuntimeController(deps, ptyId),
    stopForReplacement: (id, current) => stopForReplacement(deps, id, current),
    kill: (ptyId) => killPtyFromRuntimeController(deps, ptyId),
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
    reportFocusLost: async (ptyId) => {
      try {
        await getProviderForPty(ptyId).reportFocusLost?.(ptyId)
      } catch {
        /* best effort: an older daemon rejects the request */
      }
    },
    hasPty: (ptyId) => hasPtyFromRuntimeController(deps, ptyId),
    getPtyAvailability: (ptyId) => getPtyAvailabilityFromRuntimeController(deps, ptyId),
    awaitLocalPtyProviderStartup: async () => {
      await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
    },
    listProcesses: (hostId, opts) => listProcessesFromRuntimeController(deps, hostId, opts),
    listLocalProcessesForExitProof: () => listLocalProcessesForExitProofFromRuntimeController(deps),
    listProcessesWithHostScope: (opts) =>
      listProcessesWithHostScopeFromRuntimeController(deps, opts),
    supportsForegroundProcessEvidence: (hostId) =>
      supportsForegroundProcessEvidenceFromRuntimeController(hostId),
    serializeProviderBuffer: serializeProviderBufferFromRuntimeController,
    supportsVisibleProjectionSnapshot: supportsVisibleProjectionSnapshotFromRuntimeController,
    canProvideAuthoritativeBufferSnapshot:
      canProvideAuthoritativeBufferSnapshotFromRuntimeController,
    hasRendererSerializer: (ptyId) => hasRendererSerializerFromRuntimeController(ptyId),
    getRendererSerializerGeneration: (ptyId) =>
      getRendererSerializerGenerationFromRuntimeController(ptyId),
    waitForRendererSerializer: (ptyId, afterGeneration, timeoutMs, signal) =>
      waitForRendererSerializerFromRuntimeController(ptyId, afterGeneration, timeoutMs, signal),
    getSize: (ptyId) => getSizeFromRuntimeController(ptyId),
    resize: (ptyId, cols, rows) => {
      if (onActivity?.() === false) {
        return false
      }
      return resizePtyFromRuntimeController(deps, ptyId, cols, rows)
    },
    requestRepaint: (ptyId) => requestRepaintFromRuntimeController(deps, ptyId)
  }
  deps.runtime?.setPtyController(controller)
  return controller
}
