import { isLocalEnvironmentSelector } from '../../../hosts/local-environment-selector'

/** Never a real code: a pasted line must fail until the user replaces it. */
export const PAIRING_CODE_PLACEHOLDER = '<paste code>'

export type ReleaseStuckTarget =
  | { kind: 'local' }
  | { kind: 'environment'; selector: string }
  /** `runtimeId`: the connected Orca's per-start id, once a reply has named it. */
  | { kind: 'pairing'; runtimeId?: string }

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
        ? [
            '--pairing-code',
            PAIRING_CODE_PLACEHOLDER,
            '--expect-paired',
            ...(target.runtimeId ? ['--expect-runtime', target.runtimeId] : [])
          ]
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
      return target.runtimeId
        ? `the paired Orca ${target.runtimeId.slice(0, 8)}`
        : 'the paired Orca'
  }
}

export function targetJson(target: ReleaseStuckTarget): {
  kind: 'local' | 'environment' | 'pairing'
  name: string | null
} {
  return target.kind === 'environment'
    ? { kind: 'environment', name: target.selector }
    : { kind: target.kind, name: target.kind === 'pairing' ? (target.runtimeId ?? null) : null }
}

/** A paired code can name any Orca; the previewed one is the Orca whose replies carried this id. */
export function refuseOtherRuntime(
  flags: ReadonlyMap<string, string | boolean>,
  runtimeId: string | null
): TargetRefusal | null {
  const expected = flags.get('expect-runtime')
  return flags.has('expect-runtime') && (typeof expected !== 'string' || expected !== runtimeId)
    ? {
        code: 'target_mismatch',
        message:
          'This command was prepared for a different Orca, or that Orca restarted since the preview. Nothing was released; preview again.'
      }
    : null
}
