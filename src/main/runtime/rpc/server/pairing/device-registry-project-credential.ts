import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import {
  parseRuntimeProjectAccess,
  restrictedRepoIds,
  type RuntimeProjectAccess
} from '../../../../../shared/remote-runtime/pairing/runtime-project-access'
import type { DeviceEntry } from './device-entry'
import { effectiveProjectAccess } from './device-project-access'

/**
 * Where a project-scoped row keeps its credentials in orca-devices.json. Builds from before project
 * sharing ignore `projectAccess` and authenticate only the top-level credential fields, while keeping
 * unknown fields as they are on re-save. So a downgraded host still lists the row (and can revoke it)
 * but can never sign it in, where reading top-level credentials would have given it full access.
 */
export const PROJECT_SCOPED_CREDENTIAL_FIELD = 'projectScopedCredential'

// Everything an older build signs in with, plus the key-row fields it would otherwise reset.
const CREDENTIAL_FIELDS = [
  'token',
  'tokenHash',
  'exchangeToken',
  'exchangeTokenHash',
  'credentialKind',
  'devicePublicKeyB64',
  'forkedFrom',
  'ephemeral'
] as const satisfies readonly (keyof DeviceEntry)[]

const NO_PROJECTS: RuntimeProjectAccess = { kind: 'projects', repoIds: [] }

/** Each restricted row carries its effective access itself, so losing an ancestor never widens it. */
export function pinRestrictedProjectAccess(devices: readonly DeviceEntry[]): DeviceEntry[] {
  return devices.map((device) => {
    const access = effectiveProjectAccess(device, devices)
    return restrictedRepoIds(access) === null ? device : { ...device, projectAccess: access }
  })
}

/** The disk form of a row with plaintext tokens already stripped; full-access rows are unchanged. */
export function encodeDeviceRowForDisk(device: DeviceEntry): Record<string, unknown> {
  if (restrictedRepoIds(device.projectAccess) === null) {
    return device
  }
  const row: Record<string, unknown> = { ...device }
  const credential: Record<string, unknown> = {}
  for (const field of CREDENTIAL_FIELDS) {
    if (row[field] !== undefined) {
      credential[field] = row[field]
    }
    delete row[field]
  }
  return { ...row, [PROJECT_SCOPED_CREDENTIAL_FIELD]: credential }
}

/**
 * The row to validate from a stored one. A row with the container signs in only with what the
 * container holds and is always project-scoped: a top-level credential or a full/missing
 * `projectAccess` beside it (another writer's edit) never widens it.
 */
export function decodeStoredDeviceRow(row: unknown): unknown {
  if (!isRecord(row) || !(PROJECT_SCOPED_CREDENTIAL_FIELD in row)) {
    return row
  }
  const { [PROJECT_SCOPED_CREDENTIAL_FIELD]: stored, ...rest } = row
  const decoded: Record<string, unknown> = { ...rest }
  for (const field of CREDENTIAL_FIELDS) {
    delete decoded[field]
    if (isRecord(stored) && stored[field] !== undefined) {
      decoded[field] = stored[field]
    }
  }
  const access = parseRuntimeProjectAccess(rest.projectAccess)
  decoded.projectAccess = restrictedRepoIds(access) === null ? NO_PROJECTS : access
  return decoded
}
