import { homedir } from 'node:os'
import { isValidAppVersion } from '../../../shared/app-lifecycle/identity/app-version'
import { ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION } from '../../rate-limits/providers/antigravity/antigravity-usage-command'
import type {
  AgyIsolationCapability,
  probeAgyIsolationCapability
} from './agy-isolation-capability'

export const AGY_ISOLATION_MINIMUM_VERSION = '1.5.16'

export type AgyIsolationAction = 'sign in' | 'add accounts' | 'switch accounts'

export type SupportedAgyIsolation = Extract<AgyIsolationCapability, { status: 'supported' }>

export type AgyProbeTarget = {
  command?: string
  pathEnv?: string
  userHome?: string
  hasPrefixArgs?: boolean
  signal?: AbortSignal
}

const AGY_UNSUPPORTED_VERSION_BRAND = Symbol.for('orca.antigravity.unsupportedVersionError')

/** Safe, user-actionable update prompt when the installed agy is too old for profile isolation. */
export class AgyUnsupportedVersionError extends Error {
  readonly [AGY_UNSUPPORTED_VERSION_BRAND] = true
  readonly foundVersion: string
  readonly minimumVersion: string

  constructor(
    version: string | undefined,
    action: AgyIsolationAction = 'sign in',
    minimumVersion = AGY_ISOLATION_MINIMUM_VERSION
  ) {
    const safeVersion = typeof version === 'string' && isValidAppVersion(version) ? version : ''
    const detail = safeVersion ? ` (found ${safeVersion})` : ''
    super(`Update agy to ${minimumVersion}+ to ${action}${detail}.`)
    this.name = 'AgyUnsupportedVersionError'
    this.foundVersion = safeVersion
    this.minimumVersion = minimumVersion
  }
}

export function isAgyUnsupportedVersionError(error: unknown): error is AgyUnsupportedVersionError {
  return (
    error instanceof Error &&
    (error instanceof AgyUnsupportedVersionError ||
      Reflect.get(error, AGY_UNSUPPORTED_VERSION_BRAND) === true)
  )
}

export function assertAgyIsolationSupported(
  capability: AgyIsolationCapability,
  action: AgyIsolationAction,
  options?: { hasPrefixArgs?: boolean }
): asserts capability is SupportedAgyIsolation {
  const unsupportedMessage =
    action === 'switch accounts'
      ? 'This agy installation cannot isolate accounts.'
      : 'This agy command cannot isolate sign-in.'
  if (options?.hasPrefixArgs) {
    throw new Error(unsupportedMessage)
  }
  if (capability.status === 'unsupported-version') {
    throw new AgyUnsupportedVersionError(capability.version, action)
  }
  if (capability.status !== 'supported') {
    throw new Error(unsupportedMessage)
  }
}

export function assertAgyUnifiedSupported(
  capability: Pick<SupportedAgyIsolation, 'version' | 'supportsUnified'>,
  unified: boolean,
  action: AgyIsolationAction
): void {
  if (unified && !capability.supportsUnified) {
    throw new AgyUnsupportedVersionError(
      capability.version,
      action,
      ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION
    )
  }
}

export async function verifyAgyIsolationCapability(
  probe: typeof probeAgyIsolationCapability,
  action: AgyIsolationAction,
  target: AgyProbeTarget = {}
): Promise<SupportedAgyIsolation> {
  if (target.hasPrefixArgs) {
    assertAgyIsolationSupported({ status: 'unsupported-wrapper' }, action, { hasPrefixArgs: true })
  }
  const capability = await probe({
    command: target.command ?? process.env.ORCA_AGY_BINARY ?? 'agy',
    pathEnv: target.pathEnv ?? process.env.PATH ?? process.env.Path ?? '',
    userHome: target.userHome ?? homedir(),
    signal: target.signal
  })
  assertAgyIsolationSupported(capability, action)
  return capability
}

export async function verifyAgyManagedSelection(
  probe: typeof probeAgyIsolationCapability,
  target: AgyProbeTarget = {}
): Promise<(unified: boolean) => void> {
  const capability = await verifyAgyIsolationCapability(probe, 'switch accounts', target)
  return (unified: boolean) => assertAgyUnifiedSupported(capability, unified, 'switch accounts')
}
