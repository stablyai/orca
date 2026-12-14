import { hostname } from 'node:os'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { OrcaSignInServer } from '../../shared/bots/host-orca-sign-in'

/** This host's name for its signed-out copy when it is a headless Orca server (`orca serve`, orcad),
 *  as `orca auth login` names it; null on a computer with Orca's window. */
export function orcaSignInServer(runtime: { servesWithoutWindow(): boolean }): OrcaSignInServer {
  return runtime.servesWithoutWindow() ? sliceAtCodeUnitLimit(hostname(), 256) : null
}
