import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'

/** Together with the plain label: the service in use, one per address chats may move to, and one for a successor. */
const MAC_PRIMARY_STANDBY_SLOTS = [
  'primary-ho',
  'primary-ho2',
  'primary-ho3',
  'primary-ho4',
  'primary-ho5'
] as const

export type MacPrimaryStandbySlot = (typeof MAC_PRIMARY_STANDBY_SLOTS)[number]
/** Undefined is the plain label. */
export type MacPrimarySlot = MacPrimaryStandbySlot | undefined

export const MAC_PRIMARY_SLOTS: readonly MacPrimarySlot[] = [
  undefined,
  ...MAC_PRIMARY_STANDBY_SLOTS
]

export function isMacPrimaryStandbySlot(suffix: unknown): suffix is MacPrimaryStandbySlot {
  return MAC_PRIMARY_STANDBY_SLOTS.some((slot) => slot === suffix)
}

/** Every label suffix a service of this role may use, its first choice first. */
export function macDaemonSlots(primarySuffix?: string): readonly (string | undefined)[] {
  return primarySuffix ? [primarySuffix, `${primarySuffix}-ho`] : MAC_PRIMARY_SLOTS
}

/** Keep labels stable across upgrades, isolated by profile, protocol, and optional role suffix. */
export function macDaemonJobLabel(
  userDataPath: string,
  protocolVersion = PROTOCOL_VERSION,
  labelSuffix?: string
): string {
  const profileKey = createHash('sha256').update(resolve(userDataPath)).digest('hex').slice(0, 16)
  const suffix = labelSuffix ? `.${labelSuffix}` : ''
  return `com.stablyai.orca.terminal.${profileKey}.v${protocolVersion}${suffix}`
}
