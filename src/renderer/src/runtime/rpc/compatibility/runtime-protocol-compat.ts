import { evaluateRuntimeStatusCompat } from '../../../../../shared/remote-runtime/protocol/protocol-compat'
import { translate } from '@/i18n/i18n'
import { describeRuntimeCompatBlock } from '@/runtime/hosts/display/runtime-host-copy'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

/** Marker on the compat-gate block error. Tagged as a `.code` on a plain Error
 *  (not a subclass) so the gate keeps throwing an `Error` — its other consumer,
 *  the runtime-environment switch flow, reads only `.message` and is unaffected. */
export const RUNTIME_COMPAT_BLOCK_CODE = 'runtime_compat_block'

/** True when `error` is the protocol-compat block thrown by
 *  `assertRuntimeStatusCompatible` (vs a transient transport/timeout error). */
export function isRuntimeCompatBlockError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: string }).code === RUNTIME_COMPAT_BLOCK_CODE
}

/** The block that updating the server lifts; the other one needs this app updated. */
export function isServerTooOldError(error: unknown): boolean {
  return (
    error instanceof Error &&
    isRuntimeCompatBlockError(error) &&
    'compatReason' in error &&
    error.compatReason === 'server-too-old'
  )
}

// Registered by the store: importing it here would close an import cycle.
export let runtimeServerLabel = (environmentId: string): string => environmentId
export function registerRuntimeServerLabel(read: typeof runtimeServerLabel): void {
  runtimeServerLabel = read
}

export function assertRuntimeStatusCompatible(status: RuntimeStatus, environmentId: string): void {
  const verdict = evaluateRuntimeStatusCompat(status)
  if (verdict.kind === 'blocked') {
    // Keep Error message while tagging code so callers distinguish protocol blocks from transient transport failures.
    const error = new Error(
      describeRuntimeCompatBlock(verdict, translate, runtimeServerLabel(environmentId))
    )
    throw Object.assign(error, { code: RUNTIME_COMPAT_BLOCK_CODE, compatReason: verdict.reason })
  }
}

export function isRuntimeStatusCompatible(status: RuntimeStatus): boolean {
  return evaluateRuntimeStatusCompat(status).kind === 'ok'
}
