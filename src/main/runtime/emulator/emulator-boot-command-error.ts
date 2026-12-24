import { SimulatorBootCommandError } from '../../emulator/simulator-boot-command'
import type { RpcContext } from '../rpc/core'

/** The boot script's own output can hold private details, so only this computer's callers get it. */
export function bootCommandErrorFor(
  { caller, callerScope }: Pick<RpcContext, 'caller' | 'callerScope'>,
  error: unknown
): unknown {
  const local =
    (caller?.kind === 'desktop' || caller?.kind === 'local-cli') &&
    (callerScope === undefined || callerScope.kind === 'owner')
  return local && error instanceof SimulatorBootCommandError ? error.withOutput() : error
}
