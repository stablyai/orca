import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import {
  PtyExitProof,
  type PtyExitProofSource
} from '../../../pty/process-retirement/pty-exit-proof'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { publishSyntheticExit, type SyntheticExitDelivery } from '../runtime/synthetic-exit'
import { capturePtyControlTarget } from './control-target'
import { isPtyAlreadyGoneError } from './liveness'
import { ptyIncarnationById, ptyOwnership } from './ownership-state'
import { localProviderGeneration } from './registry'
import { hasAttachedPtyIdentity, resolveRestoredPtyIncarnation } from './restored-shutdown'

type ShutdownOptions = Parameters<IPtyProvider['shutdown']>[1]

// An exit can precede inventory resolution or arrive after shutdown's reply, during verification.
function observeExits(provider: IPtyProvider, id: string) {
  const generation = localProviderGeneration
  const seen = new Set<string | undefined>()
  const unsubscribe = provider.onExit((payload) => {
    if (generation === localProviderGeneration && payload.id === id) {
      seen.add(payload.incarnationId)
    }
  })
  return { provider, generation, seen, unsubscribe, references: 0 }
}

const closing = new Map<string, ReturnType<typeof observeExits>>()
function retainExits(provider: IPtyProvider, id: string) {
  let entry = closing.get(id)
  if (entry?.provider !== provider || entry.generation !== localProviderGeneration) {
    entry = observeExits(provider, id)
    closing.set(id, entry)
  }
  entry.references++
  const record = entry
  return {
    seen: record.seen,
    release() {
      if (--record.references === 0) {
        record.unsubscribe()
        if (closing.get(id) === record) {
          closing.delete(id)
        }
      }
    }
  }
}

export async function shutdownProviderAndDetectExit(
  provider: IPtyProvider,
  id: string,
  opts: ShutdownOptions
): Promise<boolean> {
  const expectedIncarnationId = opts.expectedIncarnationId ?? ptyIncarnationById.get(id)
  const exits = retainExits(provider, id)
  const observed = () =>
    expectedIncarnationId ? exits.seen.has(expectedIncarnationId) : exits.seen.size > 0
  try {
    await provider.shutdown(id, expectedIncarnationId ? { ...opts, expectedIncarnationId } : opts)
  } catch (err) {
    if (!isPtyAlreadyGoneError(err) || !observed()) {
      throw err
    }
  } finally {
    exits.release()
  }
  return observed()
}

export async function shutdownPtyTarget(
  deps: Pick<
    PtyRuntimeControllerDeps,
    'runtime' | 'store' | 'finishPtyShutdown' | 'shutdownProviderAndDetectExit'
  > &
    SyntheticExitDelivery & {
      hasPendingExit?: (id: string, incarnationId?: string) => boolean
      retiredRejectedPtyIds?: ReadonlyMap<string, unknown>
    },
  provider: IPtyProvider,
  id: string,
  connectionId: string | null,
  options: ShutdownOptions,
  verify?: (observed: boolean) => Promise<boolean>
): Promise<'observed' | 'retired' | 'failed'> {
  const exits = retainExits(provider, id)
  const current = capturePtyControlTarget(id, undefined, deps.store)
  try {
    const attached = connectionId ? ptyOwnership.has(id) : hasAttachedPtyIdentity(id)
    const expectedIncarnationId = attached
      ? ptyIncarnationById.get(id)
      : await resolveRestoredPtyIncarnation(provider, id, deps.store, options.deadlineMs)
    if (options.expectedIncarnationId && options.expectedIncarnationId !== expectedIncarnationId) {
      throw new TerminalSessionOwnerUnverifiedError(id)
    }
    const observed = () =>
      exits.seen.has(expectedIncarnationId) ||
      deps.hasPendingExit?.(id, expectedIncarnationId) === true
    let source: PtyExitProofSource = 'shutdown-acknowledged'
    const validate = () => {
      options.validateOwner?.()
      if (!current() || (options.deadlineMs !== undefined && Date.now() >= options.deadlineMs)) {
        throw new TerminalSessionOwnerUnverifiedError(id)
      }
    }
    if (!observed()) {
      validate()
      try {
        if (
          await deps.shutdownProviderAndDetectExit(provider, id, {
            ...options,
            expectedIncarnationId,
            validateOwner: validate,
            onExitConfirmed: () => {
              source = 'stop-confirmed'
            }
          })
        ) {
          exits.seen.add(expectedIncarnationId)
        }
      } catch (err) {
        if (!isPtyAlreadyGoneError(err)) {
          throw err
        }
        source = 'absent'
      }
    }
    if (verify && !(await verify(observed()))) {
      return 'failed'
    }
    const real = observed()
    if (!current(true)) {
      return real ? 'observed' : 'failed'
    }
    const proof = PtyExitProof.from(
      real ? 'exit-observed' : verify ? 'absent' : source,
      expectedIncarnationId
    )
    const incarnation = deps.finishPtyShutdown(id, connectionId, deps.store, proof)
    if (!real && !deps.retiredRejectedPtyIds?.has(id)) {
      exits.seen.add(expectedIncarnationId)
      publishSyntheticExit(deps, id, verify ? 0 : -1, incarnation, proof)
    }
    return real ? 'observed' : 'retired'
  } finally {
    exits.release()
  }
}
