import type {
  ApplyTerminalMirror,
  RuntimePtyController
} from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { adoptMaterializedRuntimePtySpawn } from './spawn-early'
import { createRuntimePtySpawnState } from './spawn-state'
import {
  armRuntimeCodexAccountRestart,
  prepareWindowsCodexAccountRestart
} from '../host-env/codex-restart-runtime'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { spawnPtyFromRuntimeController } from './spawn'
import { isCurrentPtyExit, ptyOwnership } from '../provider/ownership-state'
import { publishSyntheticExit } from './synthetic-exit'
import { markRejectedPtyStopUnconfirmed } from './kill'
import { PtyExitProof } from '../../../pty/process-retirement/pty-exit-proof'
import { stopAndWaitPtyFromRuntimeController } from './stop-and-wait'
import { dispatchRoutedPtyControl } from '../provider/routed-control'
import {
  getProviderForPty,
  getPtySshConnectionId,
  localProvider,
  resolvePtyExecutionHost
} from '../provider/registry'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { isRendererViewShowingPty, ptySizes } from '../delivery/visibility-state'
import { isHiddenRendererPty } from '../delivery/pty-hidden-delivery-gate'
import { hideRuntimeOwnedRendererDelivery } from './spawn-hidden-delivery'
import { seedAttachedRuntimeTerminal } from './seed-attached-runtime-terminal'
import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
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
  const updateTerminal = async (
    ptyId: string,
    operation: 'clearBuffer' | 'resetInputModes',
    apply?: ApplyTerminalMirror
  ): Promise<boolean> => {
    const startup = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
    const { current, release } = deps.inputQueue.watchControl(ptyId, startup)
    try {
      if (startup) {
        await startup
      }
      return await dispatchRoutedPtyControl(
        ptyId,
        deps.store,
        current,
        async (provider) => {
          // Reset both views so mobile resubscribe cannot restore stale state.
          deps.invalidateHiddenRendererPtyTail?.(ptyId)
          const window = deps.resolvePtyHolderWindow?.(ptyId)
          if (window && !window.isDestroyed() && windowHearsPty(ptyId)) {
            const channel =
              operation === 'clearBuffer'
                ? 'pty:clearBuffer:request'
                : 'pty:resetInputModes:request'
            window.webContents.send(channel, { ptyId })
          }
          try {
            await provider[operation](ptyId)
          } catch {
            /* best effort: the renderer reset still applies with older providers */
          }
        },
        apply
      )
    } finally {
      release()
    }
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
    clearBuffer: (ptyId, apply) => updateTerminal(ptyId, 'clearBuffer', apply),
    resetInputModes: (ptyId, apply) => updateTerminal(ptyId, 'resetInputModes', apply),
    serializeBuffer: (ptyId, opts) => {
      // Mobile needs exact screen state and geometry before rendering live TUI output.
      return requestSerializedBuffer(ptyId, opts)
    }
  }
}

async function attachPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<boolean> {
  if (resolvePtyExecutionHost(ptyId) !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    return false
  }
  if (provider !== localProvider || provider instanceof LocalPtyProvider) {
    return false
  }
  // A pane's own hidden claim stays its own; a reveal or exit clears main's.
  if (!isRendererViewShowingPty(ptyId) && !isHiddenRendererPty(ptyId)) {
    hideRuntimeOwnedRendererDelivery(deps, ptyId)
  }
  try {
    const sequenceBeforeProviderAttach = deps.runtime?.getPtyOutputSequence?.(ptyId) ?? 0
    const sizeBeforeAttach = ptySizes.get(ptyId)
    const attachResult = await provider.attach(ptyId)
    if (attachResult?.providerSequence) {
      deps.runtime?.synchronizePtyOutputSequenceFromProvider?.(
        ptyId,
        attachResult.providerSequence,
        sequenceBeforeProviderAttach
      )
    }
    if (attachResult) {
      seedAttachedRuntimeTerminal(deps.runtime, attachResult, sizeBeforeAttach)
    }
    deps.syncPtyBackgroundedDelivery?.(ptyId, 'main-attach')
    return true
  } catch {
    return false
  }
}

function retireRejectedPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  stopConfirmed: boolean,
  incarnationId: string | undefined
): void {
  const { runtime, store, rememberRetiredRejectedPty, finishPtyShutdown } = deps
  // A same-id respawn owns the record now; this verdict is about the rejected incarnation only.
  if (!isCurrentPtyExit({ id: ptyId, incarnationId })) {
    return
  }
  rememberRetiredRejectedPty(ptyId)
  if (!stopConfirmed) {
    markRejectedPtyStopUnconfirmed(deps, ptyId, incarnationId)
    return
  }
  // Avoid duplicate renderer exits, but finalize runtime exit so a permanently closed SSH pane is not preserved.
  if (!ptyOwnership.has(ptyId)) {
    runtime?.onPtyExit(ptyId, 0, incarnationId)
    return
  }
  const proof = PtyExitProof.from('stop-confirmed', incarnationId)
  const connectionId = getPtySshConnectionId(ptyId)
  publishSyntheticExit(deps, ptyId, 0, finishPtyShutdown(ptyId, connectionId, store, proof), proof)
}
