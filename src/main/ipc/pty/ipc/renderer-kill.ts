import type {
  PtyFencedTerminationRequest,
  PtyFencedTerminationOutcome
} from '../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getPtyIpc } from '../pty-host-bindings'
import type { Store } from '../../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { TerminalIntentionalStopKind } from '../../../runtime/terminal/stop/terminal-intentional-stops'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import { resolveRestoredPtyIncarnation } from '../provider/restored-shutdown'
import { capturePtyControlTarget } from '../provider/control-target'
import { ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost,
  tryGetProviderForPty,
  type ResolvedPtyHost
} from '../provider/registry'
import { captureKillAuthority } from './kill-authority'
import { finishPtyShutdown, isPtyAlreadyGoneError } from '../provider/liveness'
import { publishSyntheticExit, stopLegacyRelayBridgedPty } from '../runtime/kill'
import type { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import {
  PtyExitProof,
  PtyRetirementWithoutProof
} from '../../../pty/process-retirement/pty-exit-proof'

export type PtyKillIpcDeps = {
  store?: Store
  runtime?: OrcaRuntimeService
  ptyWindowHolders?: PtyWindowHolderRegistry
  getLocalPtyProviderStartupPromise: (hostId?: ResolvedPtyHost) => Promise<void> | undefined
  shutdownProviderAndDetectExit: (
    provider: IPtyProvider,
    id: string,
    opts: Parameters<IPtyProvider['shutdown']>[1]
  ) => Promise<boolean>
  rememberSyntheticKillExit: (id: string, incarnationId?: string) => void
  sendPtyExitToRenderer: (payload: { id: string; code: number; incarnationId?: string }) => void
}

export function installPtyKillIpcHandler(deps: PtyKillIpcDeps): void {
  getPtyIpc().handle(
    'pty:kill',
    async (event, args: { id: string; keepHistory?: boolean; replaced?: boolean }) => {
      const authority = captureKillAuthority(deps, event, args?.id, 'pty:kill')
      if (typeof authority === 'string') {
        return
      }
      const validate = () => {
        if (!authority.valid()) {
          throw new Error('terminal_pane_owner_changed')
        }
      }
      if (authority.handoff) {
        await authority.handoff
        validate()
      }
      const resolved = authority.target ? { ...args, id: authority.target } : args
      return stopRendererOwnedPty(deps, resolved, validate)
    }
  )
  getPtyIpc().handle(
    'pty:killFenced',
    async (event, args: PtyFencedTerminationRequest | undefined) => {
      const authority = captureKillAuthority(deps, event, args?.id, 'pty:killFenced')
      if (typeof authority === 'string') {
        return { outcome: 'refused', reason: authority } satisfies PtyFencedTerminationOutcome
      }
      return stopFencedRendererPty(deps, args, authority.valid)
    }
  )
  // Agent Sleep asks before capturing anything; the kill itself still enforces it.
  getPtyIpc().handle('pty:sleepAdmitted', (_event, args: { id: string; paneKey: string }) => {
    const terminalHandle = deps.runtime?.getTerminalHandleForPaneKey(args.paneKey) ?? null
    try {
      deps.runtime?.assertAgentSleepAdmitted(args.id)
      return { admitted: true, terminalHandle }
    } catch {
      return { admitted: false, terminalHandle }
    }
  })
}

/** Label successful replacement stops as handoff; failed stops leave no label. */
export async function stopReplacedPanePty(
  deps: PtyKillIpcDeps,
  id: string,
  options?: { resumesAgent?: boolean; validateOwner?: () => void }
): Promise<void> {
  await stopRendererOwnedPtyAs(
    deps,
    { id },
    options?.resumesAgent ? 'replaced-resume' : 'replaced',
    options?.validateOwner
  )
}

/** Settle only after shutdown is observed or synthesized. */
export async function stopRendererOwnedPty(
  deps: PtyKillIpcDeps,
  args: { id: string; keepHistory?: boolean; replaced?: boolean },
  validateOwner?: () => void
): Promise<void> {
  // A restart whose replacement never spawned still keeps its pane.
  if (args?.replaced === true) {
    await stopReplacedPanePty(deps, args.id, { validateOwner })
    return
  }
  // Hibernation must retain the pane's wake binding.
  if (args?.keepHistory === true && typeof args.id === 'string') {
    deps.runtime?.assertAgentSleepAdmitted(args.id)
  }
  await stopRendererOwnedPtyAs(
    deps,
    args,
    args?.keepHistory === true ? 'reversible' : null,
    validateOwner
  )
}

async function stopRendererOwnedPtyAs(
  deps: PtyKillIpcDeps,
  args: { id: string; keepHistory?: boolean },
  intentionalStop: TerminalIntentionalStopKind | null,
  validateOwner?: () => void
): Promise<void> {
  if (typeof args?.id !== 'string' || !args.id || isRemoteRuntimePtyId(args.id)) {
    // Runtime handles belong to terminal.close; unowned routing could target a local provider.
    throw new Error('Invalid PTY provider id')
  }
  const startup = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(args.id))
  const current = capturePtyControlTarget(args.id, startup)
  const settleStop = intentionalStop
    ? deps.runtime?.intentionalPtyStops?.mark(
        args.id,
        intentionalStop,
        ptyIncarnationById.get(args.id) ?? null
      )
    : undefined
  let stopped = false
  try {
    await stopRendererOwnedPtyProcess(deps, args, startup, () => {
      if (!current()) {
        throw new Error('terminal_pane_owner_changed')
      }
      validateOwner?.()
    })
    stopped = true
  } finally {
    settleStop?.(stopped)
    if (!stopped && current()) {
      // The failed shutdown left the process running.
      deps.runtime?.clearPtyStopRequest?.(args.id)
    }
  }
}

async function stopRendererOwnedPtyProcess(
  deps: PtyKillIpcDeps,
  args: { id: string; keepHistory?: boolean },
  startupPromise: Promise<void> | undefined,
  validateOwner: () => void
): Promise<void> {
  const { store, runtime, shutdownProviderAndDetectExit } = deps
  runtime?.markPtyStopRequested?.(args.id)
  const connectionId = getPtySshConnectionId(args.id)
  const bridgedStop = stopLegacyRelayBridgedPty(
    args.id,
    connectionId,
    args.keepHistory === true,
    validateOwner
  )
  if (bridgedStop) {
    await bridgedStop
    return
  }
  if (startupPromise) {
    await startupPromise
  }
  validateOwner()
  const provider = tryGetProviderForPty(args.id)
  if (!provider && connectionId) {
    // Detached/unhydrated SSH ownership must be tombstoned, never routed to local fallback.
    const unproven = PtyRetirementWithoutProof.because(SSH_PROVIDER_UNREGISTERED_REASON)
    const incarnationId = finishPtyShutdown(args.id, connectionId, store, unproven)
    publishSyntheticExit(deps, args.id, -1, incarnationId, unproven)
    return
  }
  const shutdownProvider = provider ?? getProviderForPty(args.id)
  const retiring = capturePtyControlTarget(args.id)
  let stoppingIncarnationId = ptyIncarnationById.get(args.id)
  if (!ptyOwnership.has(args.id)) {
    stoppingIncarnationId = await resolveRestoredPtyIncarnation(shutdownProvider, args.id, store)
    validateOwner()
    if (!retiring()) {
      throw new TerminalSessionOwnerUnverifiedError(args.id)
    }
  }
  let proof: PtyExitProof
  try {
    const providerExitObserved = await shutdownProviderAndDetectExit(shutdownProvider, args.id, {
      immediate: true,
      expectedIncarnationId: stoppingIncarnationId,
      keepHistory: args.keepHistory ?? false
    })
    proof = PtyExitProof.from(
      providerExitObserved ? 'exit-observed' : 'shutdown-acknowledged',
      stoppingIncarnationId
    )
  } catch (err) {
    if (!isPtyAlreadyGoneError(err)) {
      // Failed shutdown may leave a live process; keep ownership so retry can reach it.
      throw err
    }
    proof = PtyExitProof.from('absent', stoppingIncarnationId)
  }
  // Some shutdown paths omit onExit; idempotent cleanup must cover them too.
  const incarnationId = retiring() ? finishPtyShutdown(args.id, connectionId, store, proof) : null
  if (proof.source !== 'exit-observed') {
    publishSyntheticExit(deps, args.id, -1, incarnationId, proof)
  }
}

async function stopFencedRendererPty(
  deps: PtyKillIpcDeps,
  args: PtyFencedTerminationRequest | undefined,
  valid: () => boolean
): Promise<PtyFencedTerminationOutcome> {
  if (
    !args ||
    typeof args.id !== 'string' ||
    !args.id ||
    typeof args.expectedIncarnationId !== 'string' ||
    !args.expectedIncarnationId ||
    typeof args.requireNoAgentOwner !== 'boolean' ||
    typeof args.requireUnattached !== 'boolean' ||
    (args.requireIdle !== undefined && args.requireIdle !== true) ||
    isRemoteRuntimePtyId(args.id) ||
    resolvePtyExecutionHost(args.id) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return { outcome: 'refused', reason: 'unsupported' }
  }
  try {
    await deps.getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
    if (!valid()) {
      return { outcome: 'refused', reason: 'unverifiable' }
    }
    const provider = tryGetProviderForPty(args.id)
    if (!provider?.killFenced) {
      return { outcome: 'refused', reason: 'unsupported' }
    }
    // Main attaches what it spawns, so only main sees viewers; best-effort, a later viewer sees the confirmed End.
    if (args.requireUnattached && deps.runtime?.hasTerminalViewer(args.id)) {
      return { outcome: 'refused', reason: 'attached' }
    }
    // Without a runtime to ask about viewers, keep the daemon's attached check.
    const result = await provider.killFenced({
      ...args,
      requireUnattached: args.requireUnattached && !deps.runtime
    })
    if (
      (result.outcome === 'ended' || result.outcome === 'already_exited') &&
      ptyIncarnationById.get(args.id) === args.expectedIncarnationId
    ) {
      deps.runtime?.markPtyStopRequested?.(args.id)
      finishPtyShutdown(
        args.id,
        null,
        deps.store,
        PtyExitProof.from(
          result.outcome === 'ended' ? 'shutdown-acknowledged' : 'absent',
          args.expectedIncarnationId
        )
      )
      if (result.outcome === 'already_exited') {
        deps.runtime?.onPtyExit(args.id, -1, args.expectedIncarnationId, {
          hostExitConfirmed: true
        })
      } else {
        deps.runtime?.onPtyExit(args.id, -1, args.expectedIncarnationId)
      }
      deps.rememberSyntheticKillExit(args.id, args.expectedIncarnationId)
      deps.sendPtyExitToRenderer({
        id: args.id,
        code: -1,
        incarnationId: args.expectedIncarnationId
      })
    }
    return result
  } catch {
    return { outcome: 'refused', reason: 'unverifiable' }
  }
}
