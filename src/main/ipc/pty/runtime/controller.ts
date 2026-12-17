import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { adoptMaterializedRuntimePtySpawn } from './spawn-early'
import { createRuntimePtySpawnState } from './spawn-state'
import {
  armRuntimeCodexAccountRestart,
  prepareWindowsCodexAccountRestart
} from '../host-env/codex-restart-runtime'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { spawnPtyFromRuntimeController } from './spawn'
import { retireRejectedPtyFromRuntimeController, stopAndWaitPtyFromRuntimeController } from './kill'
import {
  attachPtyFromRuntimeController,
  clearBufferFromRuntimeController,
  resetInputModesFromRuntimeController
} from './operations'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { keepsAbsentBindingForSwap } from '../ipc/spawn-absent-binding-swap'
export type PtySessionController = Required<
  Pick<
    RuntimePtyController,
    | 'spawn'
    | 'adoptStablePane'
    | 'prepareCodexAccountRestart'
    | 'attach'
    | 'stopAndWait'
    | 'retireRejectedPty'
    | 'clearBuffer'
    | 'resetInputModes'
    | 'serializeBuffer'
  >
>

export function createPtySessionController(deps: PtyRuntimeControllerDeps): PtySessionController {
  const { adoptStablePane, requestSerializedBuffer } = deps
  // As pty:spawn does: a local start waits out startup and any daemon restart, so it reaches the new daemon.
  const awaitLocalPtyStartup = async (connectionId: string | null | undefined): Promise<void> => {
    await deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(connectionId))
  }
  return {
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
      return { release, ...(keptOldAccount ? { keptOldAccount: true } : {}) }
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
    // Attach-only ingestion serves unmounted daemon sessions without creating/resizing; SSH uses leases and local PTYs already stream.
    attach: (ptyId) => attachPtyFromRuntimeController(deps, ptyId),
    retireRejectedPty: (ptyId, stopConfirmed, incarnationId) =>
      retireRejectedPtyFromRuntimeController(deps, ptyId, stopConfirmed, incarnationId),
    stopAndWait: (ptyId, opts) => stopAndWaitPtyFromRuntimeController(deps, ptyId, opts),
    clearBuffer: (ptyId) => clearBufferFromRuntimeController(deps, ptyId),
    resetInputModes: (ptyId) => resetInputModesFromRuntimeController(deps, ptyId),
    serializeBuffer: (ptyId, opts) => {
      // Mobile needs exact screen state and geometry before rendering live TUI output.
      return requestSerializedBuffer(ptyId, opts)
    }
  }
}
