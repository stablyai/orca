import { isLocalEnvironmentSelector } from '../../../hosts/local-environment-selector'

/** Never a real code: a pasted line must fail until the user replaces it. */
export const PAIRING_CODE_PLACEHOLDER = '<paste code>'

export type ReleaseStuckTarget =
  | { kind: 'local' }
  | { kind: 'environment'; selector: string }
  | { kind: 'pairing' }

export type ReleaseStuckRoute = {
  /** The parsed CLI flags only; ambient env vars never count as an explicit choice. */
  flags: ReadonlyMap<string, string | boolean>
  isRemote: boolean
  environmentSelector: string | null
}

export type TargetRefusal = {
  code: 'target_placeholder' | 'target_mismatch'
  message: string
}

/** Runs before the client is touched, so a left-in placeholder never reaches a connection. */
export function refusePlaceholderPairingCode(
  flags: ReadonlyMap<string, string | boolean>
): TargetRefusal | null {
  return flags.get('pairing-code') === PAIRING_CODE_PLACEHOLDER
    ? {
        code: 'target_placeholder',
        message: `Replace ${PAIRING_CODE_PLACEHOLDER} with the pairing code you used for the preview.`
      }
    : null
}

/** A line prepared for a paired Orca needs the explicit flag and a pairing-only route; ambient codes don't count. */
export function refuseUnpairedRoute(route: ReleaseStuckRoute): TargetRefusal | null {
  if (route.flags.get('expect-paired') !== true) {
    return null
  }
  const explicitCode = typeof route.flags.get('pairing-code') === 'string'
  return explicitCode && route.isRemote && route.environmentSelector === null
    ? null
    : {
        code: 'target_mismatch',
        message:
          "This command was prepared for a paired Orca, but it isn't connected to one. Add the same --pairing-code you used for the preview."
      }
}

export function resolveReleaseStuckTarget(route: ReleaseStuckRoute): ReleaseStuckTarget {
  const environment = route.flags.get('environment')
  if (isLocalEnvironmentSelector(environment) || !route.isRemote) {
    return { kind: 'local' }
  }
  if (route.environmentSelector !== null) {
    return {
      kind: 'environment',
      selector: typeof environment === 'string' ? environment : route.environmentSelector
    }
  }
  return { kind: 'pairing' }
}

/**
 * Pins every printed command to this run's Orca. `--expect-paired` exists only on the bulk command;
 * other commands get the placeholder alone, which still fails rather than falling back to local.
 */
export function targetArgv(target: ReleaseStuckTarget, command: 'bulk' | 'other'): string[] {
  switch (target.kind) {
    case 'local':
      return ['--environment', 'local']
    case 'environment':
      return ['--environment', target.selector]
    case 'pairing':
      return command === 'bulk'
        ? ['--pairing-code', PAIRING_CODE_PLACEHOLDER, '--expect-paired']
        : ['--pairing-code', PAIRING_CODE_PLACEHOLDER]
  }
}

export function targetLabel(target: ReleaseStuckTarget): string {
  switch (target.kind) {
    case 'local':
      return 'this computer'
    case 'environment':
      return target.selector
    case 'pairing':
      return 'the paired Orca'
  }
}

export function targetJson(target: ReleaseStuckTarget): {
  kind: 'local' | 'environment' | 'pairing'
  name: string | null
} {
  return target.kind === 'environment'
    ? { kind: 'environment', name: target.selector }
    : { kind: target.kind, name: null }
}
