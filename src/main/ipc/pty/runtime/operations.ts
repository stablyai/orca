import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { isRendererViewShowingPty, ptySizes } from '../../../pty/delivery/visibility-state'
import { isHiddenRendererPty } from '../../../pty/delivery/pty-hidden-delivery-gate'
import { hideRuntimeOwnedRendererDelivery } from './spawn-hidden-delivery'
import { seedAttachedRuntimeTerminal } from './seed-attached-runtime-terminal'
import { rendererSerializerReadiness } from '../pane/serializer-state'
import {
  getProviderForPty,
  localProvider,
  resolvePtyExecutionHost
} from '../../../providers/pty/registry'
import { inspectPtyProviderProcess } from '../../../providers/pty/process-inspection'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'

export { writePtyFromRuntimeController } from './runtime-pty-write'

export async function probePtyLivenessFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<boolean | null> {
  try {
    // A local provider cannot prove remote-host absence.
    if (isRemoteRuntimePtyId(ptyId)) {
      return null
    }
    // Pre-swap fallback cannot authoritatively answer for restored daemon PTYs.
    const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
    if (startupPromise) {
      await startupPromise
    }
    const provider = getProviderForPty(ptyId)
    if (provider.probePtyLiveness) {
      return await provider.probePtyLiveness(ptyId)
    }
    // Only in-process providers prove sole ownership without a liveness probe (#12393).
    if (provider instanceof LocalPtyProvider) {
      return provider.hasPty(ptyId)
    }
    return null
  } catch {
    return null
  }
}

export async function attachPtyFromRuntimeController(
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
  const records = deps.runtime?.parts.records
  const generation = records?.ptyGenerations.of(ptyId)
  const held = deps.runtime?.parts.output.holdFirstAttachOutput(ptyId)
  try {
    const sequenceBeforeProviderAttach = deps.runtime?.parts.output.getPtyOutputSequence(ptyId) ?? 0
    const sizeBeforeAttach = ptySizes.get(ptyId)
    const attachResult = await provider.attach(ptyId)
    if (generation !== undefined && !records?.ptyGenerations.isCurrent(ptyId, generation)) {
      return false
    }
    if (attachResult?.providerSequence) {
      deps.runtime?.parts.screens.synchronizePtyOutputSequenceFromProvider(
        ptyId,
        attachResult.providerSequence,
        sequenceBeforeProviderAttach,
        attachResult.snapshot,
        held?.ring
      )
    }
    if (attachResult) {
      deps.runtime?.parts.ptyHost.daemonLaunchNotes.recordMainAttach(ptyId, attachResult)
      seedAttachedRuntimeTerminal(deps.runtime, attachResult, sizeBeforeAttach)
    }
    deps.syncPtyBackgroundedDelivery?.(ptyId, 'main-attach')
    if (attachResult) {
      deps.options?.onRuntimePtyAttached?.(ptyId, attachResult.incarnationId, provider)
    }
    return true
  } catch {
    return false
  } finally {
    held?.release()
  }
}

export async function getForegroundProcessFromRuntimeController(ptyId: string) {
  try {
    return await getProviderForPty(ptyId).getForegroundProcess(ptyId)
  } catch {
    return null
  }
}

export function supportsForegroundObservationFromRuntimeController(ptyId: string): boolean {
  try {
    return getProviderForPty(ptyId).supportsForegroundObservation?.(ptyId) === true
  } catch {
    return false
  }
}

export async function inspectProcessFromRuntimeController(
  ptyId: string,
  options?: { expectedIncarnationId?: string; foregroundOnly?: boolean }
) {
  return inspectPtyProviderProcess(getProviderForPty(ptyId), ptyId, options)
}

export async function confirmForegroundProcessFromRuntimeController(ptyId: string) {
  try {
    const provider = getProviderForPty(ptyId)
    // Cached foreground identity cannot resolve a fresh shell conflict.
    return (await provider.confirmForegroundProcess?.(ptyId)) ?? null
  } catch {
    return null
  }
}

export async function confirmShellForegroundFromRuntimeController(ptyId: string) {
  try {
    return (await getProviderForPty(ptyId).confirmShellForeground?.(ptyId)) ?? false
  } catch {
    return false
  }
}

export async function getCwdFromRuntimeController(ptyId: string) {
  try {
    const cwd = await getProviderForPty(ptyId).getCwd(ptyId)
    return cwd || null
  } catch {
    return null
  }
}

export async function hasChildProcessesFromRuntimeController(ptyId: string) {
  try {
    return await getProviderForPty(ptyId).hasChildProcesses(ptyId)
  } catch {
    return false
  }
}

export async function clearBufferFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<void> {
  deps.invalidateHiddenRendererPtyTail?.(ptyId)
  // Clear renderer and provider histories so mobile resubscribe cannot restore stale output.
  const window = deps.resolvePtyHolderWindow?.(ptyId)
  if (window && !window.isDestroyed() && windowHearsPty(ptyId)) {
    window.webContents.send('pty:clearBuffer:request', { ptyId })
  }
  try {
    await getProviderForPty(ptyId).clearBuffer(ptyId)
  } catch {
    /* best effort: renderer clear still handles local PTYs */
  }
}

export async function resetInputModesFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): Promise<void> {
  deps.invalidateHiddenRendererPtyTail?.(ptyId)
  // Remote reset must also ground this host window's pane.
  const window = deps.resolvePtyHolderWindow?.(ptyId)
  if (window && !window.isDestroyed() && windowHearsPty(ptyId)) {
    window.webContents.send('pty:resetInputModes:request', { ptyId })
  }
  try {
    await getProviderForPty(ptyId).resetInputModes(ptyId)
  } catch {
    /* best effort: an older daemon or relay rejects the request */
  }
}

const settledLocalPtyProviderStartups = new WeakSet<Promise<void>>()
const watchedLocalPtyProviderStartups = new WeakSet<Promise<void>>()

function readReadyPtyProvider(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  read: (provider: IPtyProvider) => boolean | null
): boolean | null {
  try {
    // A local provider cannot prove remote-host absence.
    if (isRemoteRuntimePtyId(ptyId)) {
      return null
    }
    const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
    if (startupPromise && !settledLocalPtyProviderStartups.has(startupPromise)) {
      // Sync probes cannot await daemon handoff; report unknown until it settles (docs/agents-md-refs/ssh-execution-boundary.md).
      if (!watchedLocalPtyProviderStartups.has(startupPromise)) {
        watchedLocalPtyProviderStartups.add(startupPromise)
        const markSettled = (): void => {
          settledLocalPtyProviderStartups.add(startupPromise)
        }
        startupPromise.then(markSettled, markSettled)
      }
      return null
    }
    return read(getProviderForPty(ptyId))
  } catch {
    return null
  }
}

export function hasPtyFromRuntimeController(deps: PtyRuntimeControllerDeps, ptyId: string) {
  return readReadyPtyProvider(deps, ptyId, (provider) => provider.hasPty?.(ptyId) ?? null)
}

export function getPtyAvailabilityFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string
): boolean | null {
  return readReadyPtyProvider(
    deps,
    ptyId,
    (provider) => provider.getPtyAvailability?.(ptyId) ?? null
  )
}

export function resizePtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  cols: number,
  rows: number
): boolean {
  try {
    const previousSize = ptySizes.get(ptyId)
    getProviderForPty(ptyId).resize(ptyId, cols, rows)
    ptySizes.set(ptyId, { cols, rows })
    if (previousSize && (previousSize.cols !== cols || previousSize.rows !== rows)) {
      deps.invalidateHiddenRendererPtyTail?.(ptyId)
    }
    return true
  } catch {
    return false
  }
}

export function hasRendererSerializerFromRuntimeController(ptyId: string): boolean {
  // Renderer readiness decides whether its restore or the daemon snapshot seeds history.
  return rendererSerializerReadiness.has(ptyId)
}

export function getRendererSerializerGenerationFromRuntimeController(ptyId: string) {
  return rendererSerializerReadiness.generation(ptyId)
}

export function waitForRendererSerializerFromRuntimeController(
  ptyId: string,
  afterGeneration = 0,
  timeoutMs?: number,
  signal?: AbortSignal
) {
  return rendererSerializerReadiness.wait(ptyId, afterGeneration ?? 0, timeoutMs, signal)
}

export function getSizeFromRuntimeController(ptyId: string) {
  return ptySizes.get(ptyId) ?? null
}
