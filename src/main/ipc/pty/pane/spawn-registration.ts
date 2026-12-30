import { classifyTerminalCreationFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { PtyRegistrationClaim } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyHostPart } from '../../../runtime/terminal/lifecycle/pty-host-part'
import type { TerminalRecordsPart } from '../../../runtime/terminal/records/terminal-records-part'
import type { PtyRegistry } from '../../../runtime/terminal/lifecycle/pty-registry-contract'
import type { PtyRegistryPart } from '../../../runtime/terminal/lifecycle/pty-registry-part'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  isCurrentPtyExit,
  ptyIncarnationById,
  ptyOwnership,
  setAdoptedPtyOwnership,
  setPtyOwnership
} from '../../../providers/pty/ownership-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { finishPtyShutdown, isPtyAlreadyGoneError } from '../provider/liveness'
import { PtyExitProof } from '../../../pty/process-retirement/pty-exit-proof'
import { errorMessage } from '../../../../shared/errors/error-message'
import { retirePersistedStablePaneOwner } from './stable-owner'

/** Track before saving; failed save/stop must not make a potentially live process disappear from ownership. */
export function admitPtySpawnOwnership(
  registry: Pick<PtyRegistryPart, 'assertPtyRegistrationAllowed'> | undefined,
  result: PtySpawnResult
): void {
  if (result.isReattach || result.agentSessionEnsure?.disposition === 'adopted') {
    registry?.assertPtyRegistrationAllowed(result.id, result.incarnationId)
    // A failed local save must not strand a live process already admitted by its host.
    setAdoptedPtyOwnership(result.id)
  } else if (exitedBeforeAdmission(registry, result)) {
    // Its exit listener already ran; tracking it now would resurrect it.
    return
  } else {
    setPtyOwnership(result.id, LOCAL_EXECUTION_HOST_ID)
  }
  if (result.incarnationId) {
    ptyIncarnationById.set(result.id, result.incarnationId)
  }
}

/** Read incarnation-scoped early-exit proof without throwing; registration reports refusal itself. */
function exitedBeforeAdmission(
  registry: Pick<PtyRegistryPart, 'assertPtyRegistrationAllowed'> | undefined,
  result: PtySpawnResult
): boolean {
  try {
    registry?.assertPtyRegistrationAllowed(result.id, result.incarnationId)
    return false
  } catch (error) {
    if (error instanceof Error && error.message === 'agent_session_exited_during_start') {
      return true
    }
    throw error
  }
}

export async function discardUnpersistedPtySpawn(
  provider: IPtyProvider,
  result: PtySpawnResult,
  runtime:
    | {
        parts: {
          ptyHost: Pick<PtyHostPart, 'markPtyLivenessUnverifiable'>
          records: Pick<TerminalRecordsPart, 'intentionalPtyStops'>
        }
      }
    | undefined
): Promise<void> {
  if (
    result.isReattach ||
    result.agentSessionEnsure?.disposition === 'adopted' ||
    !isCurrentPtyExit(result)
  ) {
    return
  }
  // Discard cleanup is intentional stop, not agent completion; preserve the pane tab.
  const settleStop = runtime?.parts.records.intentionalPtyStops.mark(
    result.id,
    'replaced',
    result.incarnationId ?? null
  )
  let stopped = false
  try {
    let proof: PtyExitProof
    try {
      await provider.shutdown(result.id, {
        immediate: true,
        ...(result.incarnationId ? { expectedIncarnationId: result.incarnationId } : {})
      })
      proof = PtyExitProof.from('shutdown-acknowledged', result.incarnationId)
    } catch (error) {
      if (!isPtyAlreadyGoneError(error)) {
        console.warn('[pty] failed to clean up PTY after persistence failure:', error)
        // An observed exit, or a same-id replacement, outranks a lost control reply.
        if (
          !ptyOwnership.has(result.id) ||
          ptyIncarnationById.get(result.id) !== result.incarnationId
        ) {
          return
        }
        // Keep potentially live ownership as unverifiable until observed exit or successful cleanup.
        runtime?.parts.ptyHost.markPtyLivenessUnverifiable(
          result.id,
          `discard shutdown failed: ${errorMessage(error)}`
        )
        return
      }
      proof = PtyExitProof.from('absent', result.incarnationId)
    }
    stopped = true
    // The proof names this incarnation, so a replacement that arrived meanwhile keeps its own.
    finishPtyShutdown(result.id, null, undefined, proof)
  } finally {
    settleStop?.(stopped)
  }
}

// Successful registration must remain synchronous through spawn publication.
export function registerPersistedPtySpawn(
  runtime: OrcaRuntimeService | undefined,
  store: Store | undefined,
  claim: PtyRegistrationClaim | undefined,
  result: PtySpawnResult | undefined,
  ...args: Parameters<PtyRegistry['registerPty']>
): Promise<never> | undefined {
  try {
    if (
      claim &&
      !runtime?.parts.ptyHost.ptyRegistrationClaims.narrow(args[0], claim, args[3]?.incarnationId)
    ) {
      throw new PaneOwnerContentionError()
    }
    runtime?.parts.registry.registerPty(...args)
  } catch (error) {
    const failure = classifyTerminalCreationFailure(error, result)
    const [ptyId, worktreeId, connectionId, binding] = args
    // An exit during the binding write precedes runtime surface registration.
    if (
      error instanceof Error &&
      error.message === 'agent_session_exited_during_start' &&
      runtime?.parts.ptyHost.getPtyLivenessVerdict(ptyId)?.status === 'exited' &&
      binding
    ) {
      return retirePersistedStablePaneOwner(
        store,
        { ...binding, ptyId, persistedIncarnationId: binding.incarnationId },
        worktreeId,
        connectionId
      ).then(() => {
        throw failure
      })
    }
    throw failure
  }
  return undefined
}
