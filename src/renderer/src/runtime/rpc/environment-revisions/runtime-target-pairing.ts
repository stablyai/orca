import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeEnvironmentPairingId } from '../../hosts/teammate-views/teammate-view-environment'
import { runtimeEnvironmentPairingChangedError } from './runtime-environment-pairing-refresh'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision
} from './runtime-environment-revision'

// The guard stays in the renderer, even if the target is serialized.
export const runtimeRequestGuard = Symbol('runtimeRequestGuard')

export type RuntimeRequestGuard = { revision: number | undefined; assertCurrent: () => void }

/** Scoped to one operation so nested requests, including fallback and paged reads, share its guard. */
export type RuntimeRpcTarget = RuntimeClientTarget & {
  readonly [runtimeRequestGuard]?: RuntimeRequestGuard
}

export type RuntimeTargetPairing<T extends RuntimeRpcTarget> = RuntimeRequestGuard & {
  target: T & { readonly [runtimeRequestGuard]: RuntimeRequestGuard }
  isCurrent: () => boolean
}

/** A removed and re-added host may reuse a revision. Only its original registration can answer. */
export function captureRuntimeTargetPairing<T extends RuntimeRpcTarget>(
  target: T,
  expectedRevision?: number,
  assertOperationCurrent?: () => void
): RuntimeTargetPairing<T> {
  const id =
    target.kind === 'environment' ? runtimeEnvironmentPairingId(target.environmentId) : null
  const registration = id === null ? undefined : getRuntimeEnvironmentRegistration(id)
  const revision =
    expectedRevision ??
    target[runtimeRequestGuard]?.revision ??
    (id === null ? undefined : getRuntimeEnvironmentRevision(id))
  const isCurrent = (): boolean =>
    id === null
      ? revision === undefined
      : revision !== undefined &&
        getRuntimeEnvironmentRegistration(id) === registration &&
        getRuntimeEnvironmentRevision(id) === revision
  const assertCurrent = (): void => {
    if (!isCurrent()) {
      throw runtimeEnvironmentPairingChangedError()
    }
    target[runtimeRequestGuard]?.assertCurrent()
    assertOperationCurrent?.()
  }
  const guardedTarget = { ...target, [runtimeRequestGuard]: { revision, assertCurrent } }
  return { target: guardedTarget, revision, isCurrent, assertCurrent }
}
