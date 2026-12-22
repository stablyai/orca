import type { RpcContext } from '../../core'

/** A phone must name the login it confirmed removing; ID-only removal stays for desktop callers. */
export function removalExpectedEmail(
  params: { expectedEmail?: string },
  context: RpcContext
): string | undefined {
  if (params.expectedEmail === undefined && context.callerScope?.kind === 'mobile') {
    throw new Error('Update Orca on this phone to remove accounts. Nothing was removed.')
  }
  return params.expectedEmail
}
